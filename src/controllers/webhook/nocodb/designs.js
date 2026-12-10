import DesignMediaSyncService from "services/workplace/design-media-sync-service";

const MESSAGES = {
  synced: "images uploaded to NocoDB",
  cleared: "no image found, field cleared",
  no_access:
    "Drive file or folder not found, or not shared with the service account; field unchanged",
  invalid_link: "Invalid or empty link_render"
};

export default class DesignsController {
  static async sync4View(ctx) {
    return DesignsController.#sync(ctx, "sync4View", "4view");
  }

  static async syncRender(ctx) {
    return DesignsController.#sync(ctx, "syncRender", "Render");
  }

  static async #sync(ctx, method, label) {
    const payload = await ctx.req.json().catch(() => ({}));
    const tableId = payload?.data?.table_id;
    const recordId = payload?.data?.rows?.[0]?.id;

    if (!tableId || !recordId) {
      return ctx.json(
        { error: "Invalid payload: table_id or record id is missing" },
        400
      );
    }

    const service = new DesignMediaSyncService(ctx.env);
    const result = await service[method](tableId, recordId);

    if (result.status === "invalid_link") {
      return ctx.json({ message: MESSAGES.invalid_link }, 400);
    }
    if (result.status === "no_access") {
      return ctx.json({ message: `${label}: ${MESSAGES.no_access}` }, 404);
    }

    return ctx.json(
      { message: `${label} ${MESSAGES[result.status]}`, ...result },
      200
    );
  }
}
