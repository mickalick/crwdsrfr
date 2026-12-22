-- Posts can name a venue that isn't on the site's list (New Post form → Venue).
-- A post has venue_id (from venues.json) OR venue_name (as typed), never both.

alter table public.posts add column if not exists venue_name text;

alter table public.posts drop constraint if exists venue_name_valid;
alter table public.posts add constraint venue_name_valid
  check (venue_name is null or (venue_id is null and char_length(trim(venue_name)) between 1 and 80));

grant update (venue_name) on public.posts to authenticated;

-- Changing it sends the post back for review, like every other part of a post.
-- (Its own trigger, so the existing review function doesn't have to be replaced.)
create or replace function public.reset_post_review_venue_name()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.venue_name is distinct from old.venue_name then
    new.status      := 'pending';
    new.reviewed_at := null;
    new.edited_at   := now();
  end if;
  return new;
end;
$$;

drop trigger if exists before_post_update_venue_name on public.posts;
create trigger before_post_update_venue_name
  before update on public.posts
  for each row execute function public.reset_post_review_venue_name();
