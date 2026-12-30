-- SRF Spotlight, part 2: past Spotlights, and everything the Admin page's Spotlight tab needs.
-- Runs after 20261230120000_spotlight.sql.

alter table public.spotlight_songs add column reviewed_at timestamptz;

-- The review queue moved from the modal to the Admin page (admin_spotlight_songs, below)
drop function public.spotlight_pending();

-- ---------- Everyone ----------

-- Every past Spotlight, newest first. The current one (the latest) is left out.
create function public.spotlight_past()
returns table (title text, artist text, url text, featured_at timestamptz, votes int)
language sql stable security definer set search_path = '' as $$
  select s.title, s.artist, s.url, s.featured_at,
         (select count(*)::int from public.spotlight_votes v where v.song_id = s.id)
  from public.spotlight_songs s
  where s.status = 'featured'
  order by s.featured_at desc
  offset 1;
$$;

-- ---------- Admins ----------

-- Everything on the Spotlight tab, in one go: all songs except old rejected ones (only the last 20 of those)
create function public.admin_spotlight_songs()
returns table (
  id uuid, title text, artist text, url text, status text, votes int,
  submitted_by_username text, created_at timestamptz, reviewed_at timestamptz, featured_at timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.am_i_admin() is not true then raise exception 'Admins only.'; end if;
  return query
    select s.id, s.title, s.artist, s.url, s.status,
           (select count(*)::int from public.spotlight_votes v where v.song_id = s.id),
           p.username::text, s.created_at, s.reviewed_at, s.featured_at
    from public.spotlight_songs s
    left join public.profiles p on p.id = s.submitted_by
    where s.status <> 'rejected'
       or s.id in (
         select r.id from public.spotlight_songs r
         where r.status = 'rejected'
         order by r.reviewed_at desc nulls last
         limit 20
       )
    order by s.created_at;
end;
$$;

-- Now also works on rejected songs, for changing your mind
create or replace function public.review_spotlight_song(p_song uuid, p_decision text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.am_i_admin() is not true then raise exception 'Admins only.'; end if;
  if p_decision is null or p_decision not in ('approved', 'rejected') then raise exception 'Unknown decision.'; end if;
  update public.spotlight_songs s set status = p_decision, reviewed_at = now()
  where s.id = p_song and s.status in ('pending', 'approved', 'rejected');
  if not found then raise exception 'That song was already handled.'; end if;
exception when unique_violation then
  raise exception 'That song is already waiting for review or up for a vote.';
end;
$$;

-- Fixes a song's details, or (p_song null) adds a new one that goes straight up for a vote
create function public.admin_save_spotlight_song(p_song uuid, p_title text, p_artist text, p_url text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  my_key text := public.spotlight_key(trim(p_url));
begin
  if public.am_i_admin() is not true then raise exception 'Admins only.'; end if;
  if coalesce(char_length(trim(p_title)), 0) not between 1 and 100
     or coalesce(char_length(trim(p_artist)), 0) not between 1 and 100 then
    raise exception 'Add the song and the artist (up to 100 characters each).';
  end if;
  if my_key is null or char_length(trim(p_url)) > 300 then
    raise exception 'Add a YouTube or SoundCloud link to the song.';
  end if;

  if p_song is null then
    insert into public.spotlight_songs (title, artist, url, song_key, status, submitted_by, reviewed_at)
    values (trim(p_title), trim(p_artist), trim(p_url), my_key, 'approved', auth.uid(), now());
  else
    update public.spotlight_songs s
    set title = trim(p_title), artist = trim(p_artist), url = trim(p_url), song_key = my_key
    where s.id = p_song;
    if not found then raise exception 'That song doesn''t exist any more.'; end if;
  end if;
exception when unique_violation then
  raise exception 'That song is already waiting for review or up for a vote.';
end;
$$;

-- Takes a song out of the current/past Spotlights and puts it back up for a vote, votes included.
-- Undoing the current one brings back the Spotlight before it.
create function public.unfeature_spotlight_song(p_song uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.am_i_admin() is not true then raise exception 'Admins only.'; end if;
  update public.spotlight_songs s set status = 'approved', featured_at = null
  where s.id = p_song and s.status = 'featured';
  if not found then raise exception 'That song isn''t a Spotlight any more.'; end if;
exception when unique_violation then
  raise exception 'That song is already waiting for review or up for a vote.';
end;
$$;

-- ---------- Who can call what ----------

revoke execute on function
  public.spotlight_past(), public.admin_spotlight_songs(),
  public.admin_save_spotlight_song(uuid, text, text, text), public.unfeature_spotlight_song(uuid)
from public, anon, authenticated;

grant execute on function public.spotlight_past() to anon, authenticated;

grant execute on function
  public.admin_spotlight_songs(), public.admin_save_spotlight_song(uuid, text, text, text),
  public.unfeature_spotlight_song(uuid)
to authenticated;
