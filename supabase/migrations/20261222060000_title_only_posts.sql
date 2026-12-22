-- ============================================================
-- CRWD SRFR — Title-only posts
-- The New Post form (js/crwd-composer.js) now only requires a title, so a
-- 'discussion' post no longer needs an opener. It still can't have media or a cover.
-- Everything else in post_shape is unchanged. Existing posts all still pass.
-- (The title itself is still required: see title_length in the v1 schema.)
-- ============================================================

alter table public.posts drop constraint if exists post_shape;

alter table public.posts add constraint post_shape check (
     (post_type = 'shot'       and jsonb_array_length(media) = 1)
  or (post_type = 'gallery'    and jsonb_array_length(media) >= 2)
  or (post_type = 'discussion' and jsonb_array_length(media) = 0 and hero is null)
);
