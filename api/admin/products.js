import { requireAdmin } from "../../lib/admin-auth.js";
import { supabaseAdmin } from "../../lib/supabase.js";
import { json } from "../../lib/http.js";

function slugify(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/* Retail barcodes (EAN/UPC/Code 128/Code 39) and QR payloads we accept. */
function cleanBarcode(value) {
  const barcode = String(value ?? "").trim();
  return /^[A-Za-z0-9._/+%$ -]{4,64}$/.test(barcode) ? barcode : "";
}

function parseInteger(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) ? value : null;
  }

  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return Number(value);
  }

  return null;
}

function normalizeSizes(value) {
  if (!Array.isArray(value)) {
    return ["One size"];
  }

  const sizes = value
    .map((size) => String(size).trim())
    .filter(Boolean);

  return sizes.length ? [...new Set(sizes)] : ["One size"];
}

async function createUniqueSlug(name) {
  const base = slugify(name);

  if (!base) {
    throw new Error("Unable to generate a valid product slug.");
  }

  let slug = base;

  const { data: existing, error } = await supabaseAdmin
    .from("products")
    .select("slug")
    .like("slug", `${base}%`);

  if (error) {
    throw error;
  }

  const used = new Set((existing || []).map((row) => row.slug));

  if (!used.has(slug)) {
    return slug;
  }

  let counter = 2;

  while (used.has(`${base}-${counter}`)) {
    counter += 1;
  }

  return `${base}-${counter}`;
}

export default async function handler(req, res) {
  if (!["GET", "POST", "PATCH"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST, PATCH");

    return json(res, 405, {
      ok: false,
      error: "Method not allowed.",
    });
  }

  try {
    const auth = await requireAdmin(req);

    if (!auth.ok) {
      return json(res, auth.status, {
        ok: false,
        error: auth.error,
      });
    }

    if (req.method === "GET") {
      /* ---- Barcode lookup: GET /api/admin/products?barcode=… ---- */
      const barcode = cleanBarcode(req.query?.barcode);

      if (req.query?.barcode !== undefined) {
        if (!barcode) {
          return json(res, 400, {
            ok: false,
            error: "That does not look like a barcode.",
          });
        }

        const { data: link, error: linkError } = await supabaseAdmin
          .from("product_barcodes")
          .select("barcode, size, products ( * )")
          .eq("barcode", barcode)
          .maybeSingle();

        if (linkError) throw linkError;

        return json(res, 200, {
          ok: true,
          barcode,
          found: Boolean(link?.products),
          size: link?.size || null,
          product: link?.products || null,
        });
      }

      const [productsResult, barcodesResult] = await Promise.all([
        supabaseAdmin
          .from("products")
          .select("*")
          .order("sort_order", { ascending: true })
          .order("name", { ascending: true }),
        supabaseAdmin
          .from("product_barcodes")
          .select("barcode, product_id, size")
          .order("created_at", { ascending: true }),
      ]);

      if (productsResult.error) throw productsResult.error;
      if (barcodesResult.error) throw barcodesResult.error;

      const byProduct = new Map();

      for (const row of barcodesResult.data || []) {
        const list = byProduct.get(row.product_id) || [];
        list.push({ barcode: row.barcode, size: row.size });
        byProduct.set(row.product_id, list);
      }

      return json(res, 200, {
        ok: true,
        products: (productsResult.data || []).map((product) => ({
          ...product,
          barcodes: byProduct.get(product.id) || [],
        })),
      });
    }

    const body =
      typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};

    /* ==========================================================
       PATCH — edit an existing product, including publish state
    ========================================================== */
    if (req.method === "PATCH") {
      const productId =
        typeof body.id === "string" ? body.id.trim() : "";

      if (!productId) {
        return json(res, 400, {
          ok: false,
          error: "Product ID is required.",
        });
      }

      // Publish/unpublish-only requests just send { id, active }.
      // A full edit sends every field. Both go through the same
      // RPC — for a publish toggle, load the current row first so
      // we don't accidentally blank out its other fields.
      let current = null;

      if (
        body.name === undefined ||
        body.priceCents === undefined
      ) {
        const { data: existing, error: fetchError } = await supabaseAdmin
          .from("products")
          .select("*")
          .eq("id", productId)
          .maybeSingle();

        if (fetchError) throw fetchError;

        if (!existing) {
          return json(res, 404, {
            ok: false,
            error: "Product not found.",
          });
        }

        current = existing;
      }

      const name =
        typeof body.name === "string"
          ? body.name.trim()
          : current?.name;

      const priceCents =
        body.priceCents !== undefined
          ? parseInteger(body.priceCents)
          : current?.price_cents;

      const category =
        body.category !== undefined
          ? String(body.category || "").trim() || null
          : current?.category;

      const tag =
        body.tag !== undefined
          ? String(body.tag || "").trim() || null
          : current?.tag;

      const image =
        body.image !== undefined
          ? String(body.image || "").trim() || null
          : current?.image_url;

      const description =
        body.description !== undefined
          ? String(body.description || "").trim() || null
          : current?.description;

      const sizes =
        body.sizes !== undefined
          ? normalizeSizes(body.sizes)
          : current?.sizes || ["One size"];

      const allowDirectCheckout =
        body.allowDirectCheckout !== undefined
          ? body.allowDirectCheckout !== false
          : current?.allow_direct_checkout ?? true;

      const active =
        body.active !== undefined
          ? body.active !== false
          : current?.active ?? true;

      if (!name) {
        return json(res, 400, {
          ok: false,
          error: "Product name is required.",
        });
      }

      if (priceCents === null || priceCents === undefined || priceCents < 0) {
        return json(res, 400, {
          ok: false,
          error: "A valid non-negative price is required.",
        });
      }

      const { data, error } = await supabaseAdmin.rpc(
        "admin_update_product",
        {
          p_product_id: productId,
          p_name: name,
          p_description: description,
          p_price_cents: priceCents,
          p_category: category,
          p_sizes: sizes,
          p_tag: tag,
          p_image_url: image,
          p_alt_text: name,
          p_allow_direct_checkout: allowDirectCheckout,
          p_active: active,
        }
      );

      if (error) {
        console.error("Product update error:", error);

        return json(res, 400, {
          ok: false,
          error: error.message || "Unable to update product.",
        });
      }

      return json(res, 200, {
        ok: true,
        product: data,
      });
    }

    /* ==========================================================
       POST { action } — link or unlink a barcode
    ========================================================== */
    if (body.action === "link-barcode") {
      const barcode = cleanBarcode(body.barcode);
      const productId =
        typeof body.productId === "string" ? body.productId.trim() : "";

      if (!barcode || !productId) {
        return json(res, 400, {
          ok: false,
          error: "A barcode and a product are required.",
        });
      }

      const { data, error } = await supabaseAdmin.rpc("admin_link_barcode", {
        p_barcode: barcode,
        p_product_id: productId,
        p_size: typeof body.size === "string" ? body.size : null,
        p_created_by: auth.user.id,
      });

      if (error) {
        return json(res, 400, {
          ok: false,
          error: error.message || "Unable to link the barcode.",
        });
      }

      return json(res, 200, { ok: true, link: data });
    }

    if (body.action === "unlink-barcode") {
      const barcode = cleanBarcode(body.barcode);

      if (!barcode) {
        return json(res, 400, { ok: false, error: "A barcode is required." });
      }

      const { error } = await supabaseAdmin
        .from("product_barcodes")
        .delete()
        .eq("barcode", barcode);

      if (error) throw error;

      return json(res, 200, { ok: true });
    }

    /* ==========================================================
       POST — create a new product
    ========================================================== */
    const newBarcode =
      body.barcode === undefined || body.barcode === null || body.barcode === ""
        ? null
        : cleanBarcode(body.barcode);

    if (newBarcode === "") {
      return json(res, 400, {
        ok: false,
        error: "That does not look like a barcode.",
      });
    }

    if (newBarcode) {
      const { data: taken, error: takenError } = await supabaseAdmin
        .from("product_barcodes")
        .select("barcode")
        .eq("barcode", newBarcode)
        .maybeSingle();

      if (takenError) throw takenError;

      if (taken) {
        return json(res, 409, {
          ok: false,
          error: "This barcode is already linked to a product.",
        });
      }
    }

    const name =
      typeof body.name === "string" ? body.name.trim() : "";

    const priceCents = parseInteger(body.priceCents);
    const stock = parseInteger(body.stock);

    const category =
      typeof body.category === "string" ? body.category.trim() : "";

    const tag = typeof body.tag === "string" ? body.tag.trim() : "";

    const image =
      typeof body.image === "string" ? body.image.trim() : "";

    const description =
      typeof body.description === "string"
        ? body.description.trim()
        : "";

    const sizes = normalizeSizes(body.sizes);

    const allowDirectCheckout = body.allowDirectCheckout !== false;

    if (!name) {
      return json(res, 400, {
        ok: false,
        error: "Product name is required.",
      });
    }

    if (priceCents === null || priceCents < 0) {
      return json(res, 400, {
        ok: false,
        error: "A valid non-negative price is required.",
      });
    }

    if (stock === null || stock < 0) {
      return json(res, 400, {
        ok: false,
        error: "A valid non-negative stock quantity is required.",
      });
    }

    const slug = await createUniqueSlug(name);

    const { data, error } = await supabaseAdmin.rpc(
      "admin_create_product",
      {
        p_slug: slug,
        p_name: name,
        p_description: description || null,
        p_price_cents: priceCents,
        p_currency: "USD",
        p_category: category || null,
        p_sizes: sizes,
        p_tag: tag || null,
        p_image_url: image || null,
        p_alt_text: name,
        p_allow_direct_checkout: allowDirectCheckout,
        p_stock: stock,
        p_sort_order: 0,
        p_created_by: auth.user.id,
      }
    );

    if (error) {
      console.error("Product creation error:", error);

      return json(res, 400, {
        ok: false,
        error: error.message || "Unable to create product.",
      });
    }

    let barcodeWarning = null;

    if (newBarcode) {
      const { error: linkError } = await supabaseAdmin.rpc(
        "admin_link_barcode",
        {
          p_barcode: newBarcode,
          p_product_id: data.id,
          p_size: typeof body.barcodeSize === "string" ? body.barcodeSize : null,
          p_created_by: auth.user.id,
        }
      );

      if (linkError) {
        console.error("Barcode link error:", linkError);
        barcodeWarning =
          "The product was created, but its barcode could not be linked: " +
          linkError.message;
      }
    }

    return json(res, 201, {
      ok: true,
      product: data,
      warning: barcodeWarning,
    });
  } catch (error) {
    console.error("Admin products error:", error);

    return json(res, 500, {
      ok: false,
      error: "Unable to process product request.",
    });
  }
}