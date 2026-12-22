-- Show History on/off: "Share your show history on your profile" (Edit Profile → History).
-- Adds profiles.show_history and leaves the history out of public_profiles when it's off,
-- so hidden history never reaches other people's browsers.

-- Safety check: this file replaces the public_profiles view using the version from the v1 schema.
-- If a later migration changed that view, stop here (before anything is changed) instead of undoing it.
create temp view expected_public_profiles as
select
  p.id,
  p.username,
  case when v.ok and p.show_display_name then p.display_name end           as display_name,  -- only the profile page shows it
  case when v.ok then p.avatar_path end                                     as avatar_path,
  case when v.ok and private.is_pro(p.id) then p.hero_path end              as hero_path,
  v.ok and private.is_pro(p.id)                                             as is_pro,
  case when v.ok and p.show_status then p.status end                        as status,
  case when v.ok and p.show_anthem then p.anthem_url end                    as anthem_url,
  case when v.ok and p.show_anthem then p.anthem_title end                  as anthem_title,
  case when v.ok and p.show_about then p.bio end                            as bio,
  case when v.ok and p.show_about then p.links end                          as links,
  case when v.ok and p.show_area then p.area end                            as area,
  case when v.ok and p.show_joined then p.created_at end                    as joined_at,
  -- owners always see their own count, even when it's hidden from others
  case when v.ok and (p.show_follower_count or p.id = (select auth.uid())) then (
    select count(*) from public.follows f where f.followee_id = p.id
  ) end                                                                     as follower_count,
  v.ok and p.show_posts                                                     as posts_visible,  -- profile page: skip the post list when false
  v.ok and p.show_hyped_shows                                               as hyped_shows_visible,
  v.ok and p.show_hyped_acts                                                as hyped_acts_visible,
  v.ok and p.show_hyped_venues                                              as hyped_venues_visible,
  case when v.ok and p.show_about then p.about end                          as about,
  v.ok                                                                      as profile_visible,
  p.profile_visibility,
  p.message_requests = 'everyone'                                           as accepts_requests,
  private.is_pro(p.id) and p.show_max_badge                                 as max_badge
from public.profiles p
cross join lateral (select private.can_view_profile(p.id) as ok) v
where not private.blocked_between((select auth.uid()), p.id);

do $$
begin
  if pg_get_viewdef('public.public_profiles'::regclass) <> pg_get_viewdef('pg_temp.expected_public_profiles'::regclass) then
    raise exception 'public_profiles is different from the v1 schema; update this migration to match it first';
  end if;
end;
$$;

drop view pg_temp.expected_public_profiles;

alter table public.profiles
  add column if not exists show_history boolean not null default true;
grant update (show_history) on public.profiles to authenticated;

-- Same view, with two changes: "about", and "history_visible" at the end
create or replace view public.public_profiles as
select
  p.id,
  p.username,
  case when v.ok and p.show_display_name then p.display_name end           as display_name,  -- only the profile page shows it
  case when v.ok then p.avatar_path end                                     as avatar_path,
  case when v.ok and private.is_pro(p.id) then p.hero_path end              as hero_path,
  v.ok and private.is_pro(p.id)                                             as is_pro,
  case when v.ok and p.show_status then p.status end                        as status,
  case when v.ok and p.show_anthem then p.anthem_url end                    as anthem_url,
  case when v.ok and p.show_anthem then p.anthem_title end                  as anthem_title,
  case when v.ok and p.show_about then p.bio end                            as bio,
  case when v.ok and p.show_about then p.links end                          as links,
  case when v.ok and p.show_area then p.area end                            as area,
  case when v.ok and p.show_joined then p.created_at end                    as joined_at,
  -- owners always see their own count, even when it's hidden from others
  case when v.ok and (p.show_follower_count or p.id = (select auth.uid())) then (
    select count(*) from public.follows f where f.followee_id = p.id
  ) end                                                                     as follower_count,
  v.ok and p.show_posts                                                     as posts_visible,  -- profile page: skip the post list when false
  v.ok and p.show_hyped_shows                                               as hyped_shows_visible,
  v.ok and p.show_hyped_acts                                                as hyped_acts_visible,
  v.ok and p.show_hyped_venues                                              as hyped_venues_visible,
  -- show history is left out when it's turned off (owners always get their own back)
  case when v.ok and p.show_about then
    case when p.show_history or p.id = (select auth.uid()) then p.about else p.about - 'history' end
  end                                                                       as about,
  v.ok                                                                      as profile_visible,
  p.profile_visibility,
  p.message_requests = 'everyone'                                           as accepts_requests,
  private.is_pro(p.id) and p.show_max_badge                                 as max_badge,
  v.ok and p.show_history                                                   as history_visible  -- profile page: "keeps their show history private"
from public.profiles p
cross join lateral (select private.can_view_profile(p.id) as ok) v
where not private.blocked_between((select auth.uid()), p.id);
