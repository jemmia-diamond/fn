import { Buffer } from "node:buffer";
import HaravanAPI from "services/clients/haravan-client";
import NocoDBClient from "services/clients/nocodb-client";
import Database from "services/database";
import { NOCODB_TABLES } from "src/constants/nocodb-tables";

/**
 * Remove Vietnamese diacritical marks from a string.
 */
function removeVietnameseChars(text) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");
}

/**
 * Normalize image name from design code and material color.
 * Returns [imageNameNorm, colorNorm]
 */
function imageNameNormalizer(designCode, color) {
  const normColor = removeVietnameseChars(color)
    .replace(/ - /g, "-")
    .replace(/ /g, "-")
    .toLowerCase();
  return [
    `${designCode}--${normColor}--`.toLowerCase(),
    `${normColor}--`.toLowerCase()
  ];
}

export default class RetouchToHaravanService {
  constructor(env) {
    this.env = env;
  }

  async handle(payload) {
    const data = payload?.data?.rows?.[0];
    const tableId = payload?.data?.table_id;

    if (tableId !== NOCODB_TABLES.MARKETING.DESIGN_IMAGES) {
      throw new Error(`Ignored table ID: ${tableId}`);
    }

    if (!data) {
      throw new Error("No data found in payload");
    }

    const designId = data.designs?.id || data.design_id;
    const designCode = data.design_code;
    const materialColor = data.material_color;
    const retouchImages = data.retouch;

    if (!designId) throw new Error("design_id is missing");
    if (!designCode) throw new Error("design_code is missing");
    if (!materialColor) throw new Error("material_color is missing");
    if (
      !retouchImages ||
      !Array.isArray(retouchImages) ||
      retouchImages.length === 0
    ) {
      throw new Error("No retouch images found");
    }

    const [imageNameNorm, colorNorm] = imageNameNormalizer(
      designCode,
      materialColor
    );

    // Look up the Haravan product ID from NocoDB products table RESTfully
    const nocoClient = new NocoDBClient(this.env);
    const response = await nocoClient.listRecords(
      NOCODB_TABLES.MARKETING.JEWELRIES,
      {
        where: `(design_id,eq,${Number(designId)})`,
        limit: 1
      }
    );

    const products = response.list || [];

    if (products.length === 0) {
      throw new Error(`No product found for design_id: ${designId}`);
    }

    const haravanProductId = products[0].haravan_product_id;
    if (!haravanProductId) {
      throw new Error(
        `Product has no haravan_product_id for design_id: ${designId}`
      );
    }

    await this.#replaceColorImages(
      haravanProductId,
      retouchImages,
      imageNameNorm,
      colorNorm
    );

    return {
      success: true,
      haravanProductId,
      imagesUploaded: retouchImages.length
    };
  }

  async #replaceColorImages(
    haravanProductId,
    retouchImages,
    imageNameNorm,
    colorNorm
  ) {
    const haravanApi = new HaravanAPI(this.env.HARAVAN_NOCODB_TOKEN);

    const existingImages =
      await haravanApi.productImage.getImages(haravanProductId);
    const imagesToDelete = (existingImages?.images || []).filter(
      (img) => img.src && img.src.includes(colorNorm)
    );

    for (let i = 0; i < retouchImages.length; i++) {
      const r = retouchImages[i];
      const ext = r.title?.includes(".") ? r.title.split(".").pop() : "png";
      const fileName = `${imageNameNorm}${String(i + 1).padStart(2, "0")}.${ext}`;

      if (!r.signedUrl) {
        throw new Error(`Retouch image ${r.title} has no signedUrl`);
      }

      // Haravan answers 422 when told to fetch an R2 presigned URL as `src`,
      // so download the file here and send the bytes as a base64 attachment.
      const file = await fetch(r.signedUrl);
      if (!file.ok) {
        throw new Error(
          `Failed to download retouch image ${r.title}: ${file.status}`
        );
      }
      const attachment = Buffer.from(await file.arrayBuffer()).toString(
        "base64"
      );

      try {
        await haravanApi.productImage.createImage(haravanProductId, {
          attachment,
          filename: fileName
        });
      } catch (error) {
        throw haravanError(error, "uploading retouch image");
      }
    }

    for (const image of imagesToDelete) {
      try {
        await haravanApi.productImage.deleteImage(haravanProductId, image.id);
      } catch (error) {
        throw haravanError(error, "deleting old retouch image");
      }
    }

    if (imagesToDelete.length) {
      const db = Database.instance(this.env);
      await db.images.deleteMany({
        where: { id: { in: imagesToDelete.map((img) => BigInt(img.id)) } }
      });
    }
  }
}

function haravanError(error, action) {
  const status = error.response?.status;
  if (!status) return error;

  const body = error.response.data;
  const detail =
    body?.errors != null
      ? JSON.stringify(body.errors)
      : JSON.stringify(body ?? "");
  const wrapped = new Error(
    `Haravan ${status} ${action}: ${detail}`.slice(0, 500)
  );
  wrapped.name = "HaravanAPIError";
  wrapped.cause = error;
  return wrapped;
}
