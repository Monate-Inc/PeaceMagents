-- ============================================================
-- Migration 011: the December drop
--
-- Adds the Members Only tee (eight washes), the Just Peace tee
-- and three graphic tees, every one at $15.
--
-- They go live as ENQUIRE-ONLY with zero counted stock: shoppers see
-- them and can ask, but nobody can pay for a tee that has not been
-- counted. To sell one online: Admin > add its stock, then switch on
-- direct checkout for it.
--
-- Safe to re-run: existing rows are left exactly as they are.
-- ============================================================

insert into public.products (
  slug, name, description, price_cents, currency, category, sizes, tag,
  image_url, alt_text, allow_direct_checkout, active, stock, sort_order
) values
  ('members-only-tee-pink', 'Members Only Tee — Pink', 'The Members Only Worldwide print on a washed pink tee. Reach for the stars, your universe awaits.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], 'Members Only', 'assets/members-only/pink.webp', 'Washed pink PeaceMagents Members Only tee, worn', false, true, 0, 20),
  ('members-only-tee-blue', 'Members Only Tee — Blue', 'The Members Only Worldwide print on a washed blue tee. Reach for the stars, your universe awaits.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], 'Members Only', 'assets/members-only/blue.webp', 'Person in a washed blue Members Only tee lying on grass among the other colours', false, true, 0, 21),
  ('members-only-tee-purple', 'Members Only Tee — Purple', 'The Members Only Worldwide print, in white on a washed purple tee. Reach for the stars, your universe awaits.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], 'Members Only', 'assets/members-only/purple.webp', 'Purple PeaceMagents Members Only tee, worn beside the brand flag', false, true, 0, 22),
  ('members-only-tee-cream', 'Members Only Tee — Cream', 'The Members Only Worldwide print on a soft cream tee. Reach for the stars, your universe awaits.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], 'Members Only', 'assets/members-only/cream.webp', 'Cream PeaceMagents Members Only tee, worn with a white cap', false, true, 0, 23),
  ('members-only-tee-brown', 'Members Only Tee — Brown', 'The Members Only Worldwide print, in white on a washed brown tee. Reach for the stars, your universe awaits.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], 'Members Only', 'assets/members-only/brown.webp', 'Washed brown PeaceMagents Members Only tee seen from behind at dusk', false, true, 0, 24),
  ('members-only-tee-stone', 'Members Only Tee — Stone', 'The Members Only Worldwide print on a marbled stone grey wash. Reach for the stars, your universe awaits.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], 'Members Only', 'assets/members-only/stone.webp', 'Marbled stone grey PeaceMagents Members Only tee, worn with a cross pendant', false, true, 0, 25),
  ('members-only-tee-sage', 'Members Only Tee — Sage', 'Pale sage with a camo-filled Members Only Worldwide print. Reach for the stars, your universe awaits.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], 'Members Only', 'assets/members-only/sage.webp', 'Pale sage PeaceMagents Members Only tee with a camo print, worn with a bucket hat', false, true, 0, 26),
  ('members-only-tee-ash', 'Members Only Tee — Ash', 'The Members Only Worldwide print on a light ash tee. Reach for the stars, your universe awaits.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], 'Members Only', 'assets/members-only/ash.webp', 'Light ash PeaceMagents Members Only tee, worn beside the brand flag', false, true, 0, 27),
  ('just-peace-tee-pink', 'Just Peace Tee — Pink', 'Full-back Just Peace Magents print in black and red on pink, with a small Peace hit on the chest.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], null, 'assets/shop/est-2024-tee-pink.webp', 'Pink PeaceMagents tee with a large black and red back print, worn', false, true, 0, 28),
  ('just-peace-tee-white', 'Just Peace Tee — White', 'Full-back Just Peace Magents print in black and red on white, with a small Peace hit on the chest.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], null, 'assets/shop/est-2024-tee-white.webp', 'White PeaceMagents tee with a large black and red back print, worn in patterned shade', false, true, 0, 29),
  ('halo-tee', 'Halo Tee', 'Tall Peace Magents lettering under a halo, in black on white. Beyond measure, grateful beyond words.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], null, 'assets/shop/halo-tee.webp', 'White t-shirt with black Peace Magents lettering under a halo', false, true, 0, 30),
  ('star-oval-tee', 'Star Oval Tee', 'Peace and Magents curved into an oval around a four-point star, in black on white.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], null, 'assets/shop/star-oval-tee.webp', 'White t-shirt with an oval Peace Magents star logo in black', false, true, 0, 31),
  ('a-place-we-call-home-tee', 'A Place We Call Home Tee', 'A hand-drawn back print of friends wrapped in blankets, sitting side by side under the line: a place we call home.', 1500, 'USD', 'tees', array['S', 'M', 'L', 'XL']::text[], null, 'assets/shop/place-we-call-home-tee.webp', 'White t-shirt with a back drawing of people in patterned blankets sitting together', false, true, 0, 32)
on conflict (slug) do nothing;
