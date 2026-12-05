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
 * The opening scroll sequence. Each beat is a photograph and the
 * product worn or hanging in it, so a shopper can buy what they are
 * looking at. If a product is unpublished its card is simply left out.
 */
export const STAGE_BEATS = [
  {
    image: "assets/hero/rack-instore.jpg",
    alt: "A rail of PeaceMagents tees hanging in store",
    shape: "wide",
    product: "resilient-manifesto-tee-bone",
    side: "right",
  },
  {
    image: "assets/world/spotted-02.jpg",
    alt: "A shopper seen from behind in a washed PeaceMagents graphic tee",
    shape: "tall",
    product: "street-alert-tee-black",
    side: "left",
  },
  {
    image: "assets/world/spotted-03.jpg",
    alt: "A shopper in a charcoal wash PeaceMagents manifesto tee",
    shape: "tall",
    product: "resilient-manifesto-tee-charcoal",
    side: "right",
  },
];
