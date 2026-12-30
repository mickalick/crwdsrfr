-- SRF Spotlight, part 4: Spotify and Apple Music links are welcome too.
-- Runs after 20261230140000_spotlight_newest.sql.

-- Song link → which song it is, however the link is written. Null if it isn't a link we can play.
-- Same links as anthemEmbed() in js/anthem.js.
create or replace function public.spotlight_key(p_url text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(
    'youtube:' || coalesce(
      substring(p_url from '^https://youtu\.be/([A-Za-z0-9_-]{11})(?:[/?#]|$)'),
      substring(p_url from '^https://(?:www\.|m\.|music\.)?youtube\.com/shorts/([A-Za-z0-9_-]{11})(?:[/?#]|$)'),
      substring(p_url from '^https://(?:www\.|m\.|music\.)?youtube\.com/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]{11})(?:[&#]|$)')
    ),
    'soundcloud:' || lower(substring(p_url from '^https://(?:www\.|m\.)?soundcloud\.com/([A-Za-z0-9_-]+/(?!(?:sets|tracks)(?:[/?#]|$))[A-Za-z0-9_-]+)/?(?:[?#]|$)')),
    'spotify:' || substring(p_url from '^https://open\.spotify\.com/(?:intl-[A-Za-z-]+/)?track/([A-Za-z0-9]{22})(?:[/?#]|$)'),
    'apple:' || coalesce(
      substring(p_url from '^https://music\.apple\.com/[a-z]{2}/song/(?:[^/?#]+/)?([0-9]+)(?:[/?#]|$)'),
      substring(p_url from '^https://music\.apple\.com/[a-z]{2}/album/[^?#]+\?(?:[^#]*&)?i=([0-9]+)(?:[&#]|$)')
    )
  );
$$;

-- The next two are unchanged except for the message about which links work

create or replace function public.suggest_spotlight_song(p_title text, p_artist text, p_url text)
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
    raise exception 'Add a YouTube, SoundCloud, Spotify or Apple Music link to the song.';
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

create or replace function public.admin_save_spotlight_song(p_song uuid, p_title text, p_artist text, p_url text)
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
    raise exception 'Add a YouTube, SoundCloud, Spotify or Apple Music link to the song.';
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
