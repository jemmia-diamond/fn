import Database from "services/database";
import LeadService from "services/erp/crm/lead/lead";
import { normalizeToStandardFormat } from "services/utils/phone-utils";

export default class FormService {
  constructor(env) {
    this.env = env;
    this.db = Database.instance(env);
  }

  async create(rawData) {
    // Promotion forms (e.g. the product page voucher booking) allow one submission per phone per promotion.
    if (await this.hasPromotionLead(rawData)) {
      return { duplicate: true };
    }

    const result = await this.db.ecomLeads.create({
      data: {
        raw_data: rawData,
        source: rawData.source || "Website"
      },
      select: {
        custom_uuid: true,
        raw_data: true,
        source: true
      }
    });

    await this.createWebsiteLead(result);

    return result;
  }

  async hasPromotionLead(rawData) {
    const promotionId = typeof rawData?.promotion_id === "string" ? rawData.promotion_id.trim() : "";
    const phone = normalizeToStandardFormat(String(rawData?.phone || ""));
    if (!promotionId || !phone) return false;

    // raw_data.phone is stored as typed on the website: match the common Vietnamese formats.
    const local = phone.startsWith("84") ? "0" + phone.slice(2) : phone;
    const phoneFormats = [...new Set([local, phone, "+" + phone])];

    const existing = await this.db.ecomLeads.findFirst({
      where: {
        AND: [
          { raw_data: { path: ["promotion_id"], equals: promotionId } },
          { OR: phoneFormats.map((value) => ({ raw_data: { path: ["phone"], equals: value } })) },
          // Hyperdrive caches identical read queries (~60s), which let a repeat submission see the
          // cached "no lead yet" result. A per-request parameter that matches every row (ids are
          // positive; value kept inside int4) makes each lookup unique, so it always reads the table.
          { id: { not: -1 - (Date.now() % 2000000000) } }
        ]
      },
      select: { id: true }
    });
    return Boolean(existing);
  }

  async createWebsiteLead(data) {
    const leadService = new LeadService(this.env);
    await leadService.processWebsiteLead(data);
  }
}
