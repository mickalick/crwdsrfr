-- ============================================================
-- CRWD SRFR — Cover shot on single-shot posts
-- The New Post form's "Cover Shot" section shows once a post has one shot,
-- so a 'shot' post (exactly one photo/video) can now have a hero (cover) too.
-- Everything else in post_shape is unchanged. Existing posts all still pass.
-- (hero may also carry "repeat": true/false — whether the cover shows again
--  among the other shots. valid_post_media already allows extra keys.)
-- ============================================================

alter table public.posts drop constraint if exists post_shape;

alter table public.posts add constraint post_shape check (
     (post_type = 'shot'       and jsonb_array_length(media) = 1)
  or (post_type = 'gallery'    and jsonb_array_length(media) >= 2)
  or (post_type = 'discussion' and jsonb_array_length(media) = 0 and hero is null
                               and char_length(trim(coalesce(opener, ''))) > 0)
);
