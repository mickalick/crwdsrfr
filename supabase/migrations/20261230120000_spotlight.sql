-- SRF Spotlight: song ideas, votes, and the song of the week.
--
-- Nobody reads or writes these tables directly: row level security is on with no policies, so
-- everything goes through the functions below. Uses am_i_admin() from the admin tools migration.

create table public.spotlight_songs (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (char_length(title) between 1 and 100),
  artist       text not null check (char_length(artist) between 1 and 100),
  url          text not null check (char_length(url) <= 300),
  song_key     text not null,                    -- which song the link is for, however the link is written
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'featured')),
  submitted_by uuid references auth.users (id) on delete set null,  -- null: sent in without an account
  created_at   timestamptz not null default now(),
  featured_at  timestamptz
);

-- The same link can only be waiting or up for a vote once. (Past Spotlights can come back.)
create unique index spotlight_songs_one_live on public.spotlight_songs (song_key) where status in ('pending', 'approved');
create index spotlight_songs_featured on public.spotlight_songs (featured_at desc) where status = 'featured';

create table public.spotlight_votes (
  song_id    uuid not null references public.spotlight_songs (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (song_id, user_id)                 -- one vote per member per song
);
create index spotlight_votes_user on public.spotlight_votes (user_id);

alter table public.spotlight_songs enable row level security;
alter table public.spotlight_votes enable row level security;
revoke all on public.spotlight_songs, public.spotlight_votes from anon, authenticated;

-- YouTube / SoundCloud link → 'youtube:<id>' / 'soundcloud:<artist>/<track>'. Null if it isn't one.
-- Same links as anthemEmbed() in js/anthem.js.
create function public.spotlight_key(p_url text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(
    'youtube:' || coalesce(
      substring(p_url from '^https://youtu\.be/([A-Za-z0-9_-]{11})(?:[/?#]|$)'),
      substring(p_url from '^https://(?:www\.|m\.|music\.)?youtube\.com/shorts/([A-Za-z0-9_-]{11})(?:[/?#]|$)'),
      substring(p_url from '^https://(?:www\.|m\.|music\.)?youtube\.com/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]{11})(?:[&#]|$)')
    ),
    'soundcloud:' || lower(substring(p_url from '^https://(?:www\.|m\.)?soundcloud\.com/([A-Za-z0-9_-]+/(?!(?:sets|tracks)(?:[/?#]|$))[A-Za-z0-9_-]+)/?(?:[?#]|$)'))
  );
$$;

-- ---------- Everyone ----------

create function public.spotlight_current()
returns table (title text, artist text, url text)
language sql stable security definer set search_path = '' as $$
  select s.title, s.artist, s.url
  from public.spotlight_songs s
  where s.status = 'featured'
  order by s.featured_at desc
  limit 1;
$$;

-- Songs up for a vote, most votes first (ties: the one that's waited longest)
create function public.spotlight_ballot()
returns table (id uuid, title text, artist text, url text, votes int, voted boolean)
language sql stable security definer set search_path = '' as $$
  select s.id, s.title, s.artist, s.url, count(v.user_id)::int, coalesce(bool_or(v.user_id = auth.uid()), false)
  from public.spotlight_songs s
  left join public.spotlight_votes v on v.song_id = s.id
  where s.status = 'approved'
  group by s.id
  order by count(v.user_id) desc, s.created_at
  limit 100;
$$;

-- Anyone can send in a song. It isn't shown until an admin approves it.
create function public.suggest_spotlight_song(p_title text, p_artist text, p_url text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me     uuid := auth.uid();
  my_key text := public.spotlight_key(trim(p_url));
  found_status text;
begin
  if coalesce(char_length(trim(p_title)), 0) not between 1 and 100
     or coalesce(char_length(trim(p_artist)), 0) not between 1 and 100 then
    raise exception 'Add the song and the artist (up to 100 characters each).';
  end if;
  if my_key is null or char_length(trim(p_url)) > 300 then
    raise exception 'Add a YouTube or SoundCloud link to the song.';
  end if;

  select s.status into found_status
  from public.spotlight_songs s
  where s.song_key = my_key and s.status in ('pending', 'approved', 'rejected')
  order by (s.status = 'rejected')
  limit 1;
  if found_status = 'approved' then raise exception 'That song is already up for a vote. Go give it yours!'; end if;
  if found_status = 'pending' then raise exception 'Someone beat you to it. That song is already waiting for review.'; end if;
  if found_status = 'rejected' then raise exception 'That song can''t be added. Try another one.'; end if;

  -- Limits on what can pile up for review. Members have their own, so a flood of
  -- anonymous songs can't stop them from sending theirs.
  if me is null then
    if (select count(*) from public.spotlight_songs s where s.status = 'pending' and s.submitted_by is null) >= 50 then
      raise exception 'We have a lot of songs to review right now. Sign in to send yours, or try again in a few days.';
    end if;
  elsif (select count(*) from public.spotlight_songs s where s.status = 'pending' and s.submitted_by = me) >= 5 then
    raise exception 'You have 5 songs waiting for review. Send more once we''ve gone through those.';
  end if;

  insert into public.spotlight_songs (title, artist, url, song_key, submitted_by)
  values (trim(p_title), trim(p_artist), trim(p_url), my_key, me);
exception when unique_violation then -- two people sent the same song at the same moment
  raise exception 'Someone beat you to it. That song is already waiting for review.';
end;
$$;

-- ---------- Members ----------

-- p_voting: true adds your vote, false takes it back. Returns the song's new count.
create function public.vote_spotlight_song(p_song uuid, p_voting boolean)
returns int
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in to vote.'; end if;
  if not exists (select 1 from public.spotlight_songs s where s.id = p_song and s.status = 'approved') then
    raise exception 'That song isn''t up for a vote any more.';
  end if;
  if p_voting then
    insert into public.spotlight_votes (song_id, user_id) values (p_song, me) on conflict do nothing;
  else
    delete from public.spotlight_votes v where v.song_id = p_song and v.user_id = me;
  end if;
  return (select count(*)::int from public.spotlight_votes v where v.song_id = p_song);
end;
$$;

-- ---------- Admins ----------

create function public.spotlight_pending()
returns table (id uuid, title text, artist text, url text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.am_i_admin() is not true then raise exception 'Admins only.'; end if;
  return query
    select s.id, s.title, s.artist, s.url
    from public.spotlight_songs s
    where s.status = 'pending'
    order by s.created_at;
end;
$$;

-- p_decision: 'approved' (up for a vote) or 'rejected' (also takes a song off the ballot)
create function public.review_spotlight_song(p_song uuid, p_decision text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.am_i_admin() is not true then raise exception 'Admins only.'; end if;
  if p_decision is null or p_decision not in ('approved', 'rejected') then raise exception 'Unknown decision.'; end if;
  update public.spotlight_songs s set status = p_decision
  where s.id = p_song and s.status in ('pending', 'approved');
  if not found then raise exception 'That song was already handled.'; end if;
end;
$$;

-- Makes a song the Spotlight right away, and takes it off the ballot. Everyone else's votes carry over.
create function public.feature_spotlight_song(p_song uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.am_i_admin() is not true then raise exception 'Admins only.'; end if;
  update public.spotlight_songs s set status = 'featured', featured_at = clock_timestamp()
  where s.id = p_song and s.status = 'approved';
  if not found then raise exception 'That song isn''t up for a vote any more.'; end if;
end;
$$;

-- ---------- Who can call what ----------

revoke execute on function
  public.spotlight_key(text), public.spotlight_current(), public.spotlight_ballot(),
  public.suggest_spotlight_song(text, text, text), public.vote_spotlight_song(uuid, boolean),
  public.spotlight_pending(), public.review_spotlight_song(uuid, text), public.feature_spotlight_song(uuid)
from public, anon, authenticated;

grant execute on function
  public.spotlight_current(), public.spotlight_ballot(), public.suggest_spotlight_song(text, text, text)
to anon, authenticated;

grant execute on function
  public.vote_spotlight_song(uuid, boolean), public.spotlight_pending(),
  public.review_spotlight_song(uuid, text), public.feature_spotlight_song(uuid)
to authenticated;
