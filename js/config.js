/* Seller contact details. One place to change them. */
export const SELLER = {
  whatsappDisplay: "+263 783 057 337",
  // wa.me needs digits only: country code + number, no "+", no spaces.
  whatsappNumber: "263783057337",
  email: "Jabulaniparkie8@icloud.com",
  phoneDisplay: "+263 783 057 337",
  phone: "+263783057337",
  instagram: "https://instagram.com/PEACE_MAGENTS",
  instagramHandle: "@PEACE_MAGENTS",
};

export const LOW_STOCK_THRESHOLD = 3;

/*
 * PICK YOUR PEACE: the Members Only tee, one entry per colour.
 * `flood` fills the screen when the colour is chosen and tints the
 * rest of the shop; `ink` says whether text on it is dark or light.
 */
export const MEMBERS_ONLY = [
  { key: "pink", name: "Pink", flood: "#f07cbb", ink: "dark" },
  { key: "blue", name: "Blue", flood: "#4f97e0", ink: "dark" },
  { key: "purple", name: "Purple", flood: "#57389c", ink: "light" },
  { key: "cream", name: "Cream", flood: "#ecd8b4", ink: "dark" },
  { key: "brown", name: "Brown", flood: "#674c2c", ink: "light" },
  { key: "stone", name: "Stone", flood: "#9a9a8f", ink: "dark" },
  { key: "sage", name: "Sage", flood: "#c3d4ab", ink: "dark" },
  { key: "ash", name: "Ash", flood: "#d6d7d1", ink: "dark" },
].map((colour) => ({
  ...colour,
  slug: `members-only-tee-${colour.key}`,
  image: `assets/members-only/${colour.key}.webp`,
}));

/*
 * CREW ORDER: who is wearing what in assets/hero/crew.webp.
 * x and y are percentages of the photograph.
 */
export const CREW_SPOTS = [
  { colour: "sage", x: 12.7, y: 43 },
  { colour: "cream", x: 22, y: 43 },
  { colour: "blue", x: 32.4, y: 42 },
  { colour: "brown", x: 44.3, y: 42 },
  { colour: "ash", x: 56.2, y: 43 },
  { colour: "pink", x: 67.6, y: 47 },
  { colour: "purple", x: 78, y: 46 },
  { colour: "sage", x: 90.4, y: 45 },
  { colour: "blue", x: 47.3, y: 76 },
];

/* Shop-by-colour. Products not listed here simply don't match a colour filter. */
export const SHOP_COLOURS = [
  { key: "black", name: "Black", swatch: "#141414", slugs: ["worldwide-jersey", "orbit-logo-tee", "chrome-claw-tee", "street-alert-tee-black", "go-crazy-tee", "wing-logo-fuzzy-cap"] },
  { key: "white", name: "White", swatch: "#ffffff", slugs: ["camo-raglan", "wanted-mugshot-tee", "worldwide-mascot-tee", "just-peace-tee-white", "halo-tee", "star-oval-tee", "a-place-we-call-home-tee"] },
  { key: "neutral", name: "Cream and bone", swatch: "#ecd8b4", slugs: ["orbit-logo-tee-bone", "resilient-manifesto-tee-bone", "members-only-tee-cream"] },
  { key: "grey", name: "Grey", swatch: "#9a9a8f", slugs: ["resilient-manifesto-tee-charcoal", "members-only-tee-stone", "members-only-tee-ash"] },
  { key: "pink", name: "Pink", swatch: "#f07cbb", slugs: ["members-only-tee-pink", "just-peace-tee-pink"] },
  { key: "blue", name: "Blue", swatch: "#4f97e0", slugs: ["members-only-tee-blue"] },
  { key: "purple", name: "Purple", swatch: "#57389c", slugs: ["members-only-tee-purple"] },
  { key: "green", name: "Green", swatch: "#a9c08c", slugs: ["sage-graphic-tee", "members-only-tee-sage"] },
  { key: "brown", name: "Brown", swatch: "#674c2c", slugs: ["members-only-tee-brown"] },
  { key: "camo", name: "Camo", swatch: "#5c6142", slugs: ["camo-snapback", "camo-raglan"] },
];
