import GoogleDriveClient from "services/clients/google-drive-client";
import NocoDBClient from "services/clients/nocodb-client";

const RD_BASE_ID = "pb27venes8j6u17";

// Attachment columns on R&D `designs` that hold the uploaded copies; NocoDB
// stores uploads under noco/<base>/<table>/<column id> in its R2 bucket.
// The older image_4view / image_render keep their Google links, which
// product_quote still sends to Lark as the design cover.
const COLUMNS = {
  "4view": { name: "4view_image", id: "cyda9l5s1pk59b8" },
  render: { name: "rendered_images", id: "cylucb8lf9afqxg" }
};

const EXTENSIONS = { "image/png": ".png", "image/jpeg": ".jpg" };

/**
 * Copies design images from Google Drive into NocoDB storage, so the R&D
 * `designs` fields 4view_image and rendered_images hold real files that
 * NocoDB can preview.
 * Saving only a Google link does not preview: NocoDB signs every attachment
 * URL against its own bucket, where a Drive file id does not exist.
 */
export default class DesignMediaSyncService {
  constructor(env) {
    this.drive = new GoogleDriveClient(env.GOOGLE_SERVICE_ACCOUNT_KEY);
    this.noco = new NocoDBClient(env);
  }

  /**
   * @returns {Promise<{ status: "synced" | "cleared" | "no_access", files?: number }>}
   */
  async sync4View(tableId, recordId) {
    const design = await this.noco.readRecord(tableId, recordId);
    const link = design?.link_4view || "";

    const fileId = extractFileId(link);
    if (!fileId) {
      await this.noco.updateRecords(tableId, {
        id: recordId,
        [COLUMNS["4view"].name]: null,
        last_synced_4view: ""
      });
      return { status: "cleared" };
    }

    const file = await this.#getAccessible(fileId);
    if (!file) return { status: "no_access" };

    const attachments = await this.#upload(tableId, "4view", [file]);

    await this.noco.updateRecords(tableId, {
      id: recordId,
      [COLUMNS["4view"].name]: attachments,
      last_synced_4view: btoa(link)
    });
    return { status: "synced", files: attachments.length };
  }

  /**
   * @returns {Promise<{ status: "synced" | "cleared" | "no_access" | "invalid_link", files?: number }>}
   */
  async syncRender(tableId, recordId) {
    const design = await this.noco.readRecord(tableId, recordId);
    const link = design?.link_render || "";
    if (!link.includes("https://drive.google.com/drive")) {
      return { status: "invalid_link" };
    }

    // Drive lists a folder we cannot see as empty, which would wrongly clear
    // the field, so confirm access to the folder itself first.
    const folderId = link.split("/").pop().split("?")[0];
    if (!(await this.#getAccessible(folderId))) return { status: "no_access" };

    const items = await this.drive.listFiles(folderId);

    let images = items.filter((f) => f.mimeType === "image/png");
    if (images.length === 0) {
      images = items.filter((f) => f.mimeType === "image/jpeg");
    }
    images.sort((a, b) => a.name.localeCompare(b.name));

    const attachments = images.length
      ? await this.#upload(tableId, "render", images)
      : null;

    await this.noco.updateRecords(tableId, {
      id: recordId,
      [COLUMNS.render.name]: attachments,
      last_synced_render: btoa(link)
    });
    return attachments
      ? { status: "synced", files: attachments.length }
      : { status: "cleared" };
  }

  // Drive answers 404 both for deleted files and for files not shared with
  // the service account; either way there is nothing to copy.
  async #getAccessible(fileId) {
    try {
      return await this.drive.getFile(fileId);
    } catch (error) {
      if ([403, 404].includes(error.response?.status)) return null;
      throw error;
    }
  }

  // Uploads every file before anything is written, so a failure leaves the
  // record's current images untouched.
  async #upload(tableId, kind, files) {
    const path = `noco/${RD_BASE_ID}/${tableId}/${COLUMNS[kind].id}`;
    const attachments = [];

    for (const file of files) {
      const name = withExtension(file.name, file.mimeType);
      const data = await this.drive.downloadFile(file.id);

      const form = new FormData();
      form.append("file", new Blob([data], { type: file.mimeType }), name);

      const res = await this.noco.uploadAttachment({ path }, form);
      if (!Array.isArray(res) || res.length === 0) {
        throw new Error(`NocoDB upload returned no file for ${name}`);
      }
      attachments.push({ ...res[0], title: name });
    }

    return attachments;
  }
}

function extractFileId(link) {
  const match =
    link.match(/\/file\/d\/([^/?#]+)/) || link.match(/[?&]id=([^&#]+)/);
  return match ? match[1] : null;
}

function withExtension(name, mimeType) {
  if (name.includes(".")) return name;
  return name + (EXTENSIONS[mimeType] || "");
}
