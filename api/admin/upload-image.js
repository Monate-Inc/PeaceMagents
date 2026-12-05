import { requireAdmin } from "../../lib/admin-auth.js";
import { supabaseAdmin } from "../../lib/supabase.js";
import { json, methodNotAllowed } from "../../lib/http.js";

const BUCKET = "product-images";
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_BYTES = 5 * 1024 * 1024; // 5MB

export const config = {
  api: {
    bodyParser: false,
  },
};

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/* The Content-Type header is set by the browser and can be anything —
   check the file's own signature before storing it publicly. */
function matchesType(buffer, contentType) {
  if (contentType === "image/jpeg") {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (contentType === "image/png") {
    return buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
  }

  return (
    buffer.subarray(0, 4).toString("latin1") === "RIFF" &&
    buffer.subarray(8, 12).toString("latin1") === "WEBP"
  );
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return methodNotAllowed(res, ["POST"]);
  }

  try {
    const auth = await requireAdmin(req);

    if (!auth.ok) {
      return json(res, auth.status, {
        ok: false,
        error: auth.error,
      });
    }

    const contentType = req.headers["content-type"] || "";

    if (!ALLOWED_TYPES.has(contentType)) {
      return json(res, 400, {
        ok: false,
        error: "Only JPEG, PNG or WebP images are allowed.",
      });
    }

    const buffer = await readRawBody(req);

    if (buffer.length === 0) {
      return json(res, 400, { ok: false, error: "No image data received." });
    }

    if (!matchesType(buffer, contentType)) {
      return json(res, 400, {
        ok: false,
        error: "That file is not a valid JPEG, PNG or WebP image.",
      });
    }

    if (buffer.length > MAX_BYTES) {
      return json(res, 400, { ok: false, error: "Image must be under 5MB." });
    }

    const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

    const { error: uploadError } = await supabaseAdmin.storage
      .from(BUCKET)
      .upload(fileName, buffer, { contentType, upsert: false });

    if (uploadError) {
      console.error("Image upload error:", uploadError);
      return json(res, 500, { ok: false, error: "Unable to upload image." });
    }

    const { data: publicUrlData } = supabaseAdmin.storage
      .from(BUCKET)
      .getPublicUrl(fileName);

    return json(res, 200, { ok: true, url: publicUrlData.publicUrl });
  } catch (error) {
    console.error("Upload-image error:", error);
    return json(res, 500, { ok: false, error: "Unable to upload image." });
  }
}