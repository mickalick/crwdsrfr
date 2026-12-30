-- SRF Spotlight, part 3: when each song went up for a vote, so the list can be sorted by Newest.
-- Runs after 20261230130000_spotlight_admin.sql. (Adding a column means the function has to be remade.)

drop function public.spotlight_ballot();

-- Songs up for a vote, most votes first (ties: the one that's waited longest)
create function public.spotlight_ballot()
returns table (id uuid, title text, artist text, url text, votes int, voted boolean, added_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.title, s.artist, s.url, count(v.user_id)::int, coalesce(bool_or(v.user_id = auth.uid()), false),
         coalesce(s.reviewed_at, s.created_at)
  from public.spotlight_songs s
  left join public.spotlight_votes v on v.song_id = s.id
  where s.status = 'approved'
  group by s.id
  order by count(v.user_id) desc, s.created_at
  limit 500;
$$;

revoke execute on function public.spotlight_ballot() from public, anon, authenticated;
grant execute on function public.spotlight_ballot() to anon, authenticated;
