import * as Sentry from "@sentry/cloudflare";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import FrappeClient from "frappe/frappe-client";
import Database from "services/database";
import ContactService from "services/erp/contacts/contact/contact";
import {
  areAllFieldsEmpty,
  fetchLeadsFromERP,
  saveLeadsToDatabase
} from "services/erp/crm/lead/utils/lead-helppers";
import { createUpdateLeadPayload } from "services/erp/crm/lead/utils/pancake-utils";
import { normalizeToStandardFormat } from "services/utils/phone-utils";

dayjs.extend(utc);

export default class LeadService {
  static ERPNEXT_PAGE_SIZE = 100;
  static SYNC_TYPE_AUTO = 1; // auto sync when deploy app
  static SYNC_TYPE_MANUAL = 0; // manual sync when call function
  constructor(env, db = Database.instance(env)) {
    this.env = env;
    this.doctype = "Lead";
    this.frappeClient = new FrappeClient({
      url: this.env.JEMMIA_ERP_BASE_URL,
      apiKey: this.env.JEMMIA_ERP_API_KEY,
      apiSecret: this.env.JEMMIA_ERP_API_SECRET
    });
    this.db = db;
    this.defaultLeadOwner = "tech@jemmia.vn";
  }

  async updateLeadInfoFromSummary(data, conversationId) {
    if (!data) return;

    const allowedFields = [
      "budget_name",
      "budget_from",
      "budget_to",
      "interested_products",
      "province",
      "purpose",
      "expected_receiving_date"
    ];

    const summariedInfo = { ...data };

    // Remove any field not in allowedFields
    Object.keys(summariedInfo).forEach((key) => {
      if (!allowedFields.includes(key)) {
        delete summariedInfo[key];
      }
    });

    if (areAllFieldsEmpty(summariedInfo)) {
      return { success: true };
    }

    let res = await this.frappeClient.postRequest("", {
      cmd: "erpnext.crm.doctype.lead.lead_methods.update_lead_from_summary",
      data: JSON.stringify({
        ...summariedInfo,
        conversation_id: conversationId
      })
    });
    return { success: true, data: res };
  }

  async findLeadByConversationId(conversationId) {
    const name = await this.getLeadNameByConversationId(conversationId);
    if (!name) return null;
    return await this.frappeClient.getDoc(this.doctype, name);
  }

  async getLeadNameByConversationId(conversationId) {
    if (!conversationId) return null;
    const name = await this.frappeClient.postRequest("", {
      cmd: "erpnext.crm.doctype.lead.lead_methods.get_lead_name_by_conversation",
      conversation_id: conversationId
    });
    return name || null;
  }

  async updateLeadFromSalesaya(name, data) {
    const currentLead = await this.frappeClient.getDoc(this.doctype, name);
    if (!currentLead) {
      return { success: false, message: "Lead does not exists" };
    }
    if (
      !currentLead.first_name ||
      currentLead.first_name.toLowerCase() === "chưa rõ"
    ) {
      currentLead.first_name = data.name;
    }
    if (!currentLead.phone) {
      currentLead.phone = data.phone;
    }
    try {
      const lead = await this.frappeClient.update(currentLead);
      return { success: true, data: lead };
    } catch (error) {
      return {
        success: false,
        message: error
      };
    }
  }

  async updateLead({
    customerPhone,
    customerName,
    platform,
    conversationId,
    customerId,
    pageId,
    pageName,
    insertedAt,
    updatedAt,
    type,
    lastestMessageAt,
    pancakeUserId,
    pancakeAvatarUrl,
    adIds
  }) {
    const leads = await this.updateLeads([
      {
        customer_phone: customerPhone,
        customer_name: customerName,
        platform: platform,
        conversation_id: conversationId,
        customer_id: customerId,
        page_id: pageId,
        page_name: pageName,
        inserted_at: insertedAt,
        updated_at: updatedAt,
        can_inbox: type === "INBOX",
        latest_message_at: lastestMessageAt,
        pancake_user_id: pancakeUserId,
        pancake_avatar_url: pancakeAvatarUrl,
        ad_ids: adIds
      }
    ]);

    if (leads && Array.isArray(leads) && leads.length > 0) {
      return leads[0];
    }
    return null;
  }

  async updateLeads(leadsData) {
    if (!Array.isArray(leadsData) || leadsData.length === 0) return [];
    const docs = leadsData.map((lead) => createUpdateLeadPayload(lead));
    const response = await this.syncLeadByBatchUpdate(docs);
    if (response?.failed_docs?.length) {
      for (const fd of response.failed_docs) {
        const conversationId = fd?.doc?.pancake_data?.conversation_id;
        console.warn(
          "update_lead_by_batch failure:",
          JSON.stringify(fd.exc || fd)
        );
        Sentry.captureMessage(
          `update_lead_by_batch failed for conversation ${conversationId}`,
          {
            level: "error",
            extra: { conversationId, exc: fd.exc }
          }
        );
      }
    }
    return response?.results || [];
  }

  async updateLeadLastMessage({
    frappeNameId,
    lastSalesMessageAt,
    lastCustomerMessageAt
  }) {
    if (!frappeNameId) return null;
    const values = { doctype: this.doctype, name: frappeNameId };
    if (lastSalesMessageAt) {
      values.last_sales_message_at = dayjs(lastSalesMessageAt)
        .utc()
        .format("YYYY-MM-DD HH:mm:ss");
    }
    if (lastCustomerMessageAt) {
      values.last_customer_message_at = dayjs(lastCustomerMessageAt)
        .utc()
        .format("YYYY-MM-DD HH:mm:ss");
    }
    if (Object.keys(values).length <= 2) return null;
    return await this.frappeClient.update(values);
  }

  async syncLeadByBatchUpdate(docs) {
    return await this.frappeClient.postRequest("", {
      cmd: "erpnext.crm.doctype.lead.lead_methods.update_lead_by_batch",
      docs: JSON.stringify(docs)
    });
  }

  async getOrCreateLead(phone, dataBuilder) {
    if (!phone) return null;

    const leads = await this.frappeClient.getList("Lead", {
      filters: [["phone", "=", phone]]
    });

    if (leads && leads.length > 0) {
      return { ...leads[0], doctype: this.doctype };
    }

    const leadData = await dataBuilder();
    return await this.frappeClient.insert(leadData);
  }

  async getLeadSource(sourceCode) {
    if (!sourceCode) return null;
    const existing = await this.frappeClient.getList("Lead Source", {
      filters: [["code", "=", sourceCode]],
      fields: ["name", "code", "pancake_platform"]
    });

    if (existing && existing.length > 0) {
      return existing[0].name;
    }
    return null;
  }

  async processWebsiteLead(data) {
    if (!data?.raw_data?.phone) return;

    try {
      const contactService = new ContactService(this.env);
      const phone = normalizeToStandardFormat(data.raw_data.phone);
      const source = await this.getLeadSource(data.source);
      const lead_owner = this.defaultLeadOwner;
      if (!source) return;

      let isNewLead = false;
      const dataBuilder = async () => {
        isNewLead = true;
        const location = data.raw_data.location;
        const provinces = await this.frappeClient.getList("Province", {
          filters: [["province_name", "LIKE", `%${location}%`]]
        });

        const fullName =
          data.raw_data.name?.trim() ||
          [data.raw_data.lastname?.trim(), data.raw_data.firstname?.trim()]
            .filter(Boolean)
            .join(" ") ||
          "Chưa rõ";

        const leadData = {
          doctype: this.doctype,
          source,
          phone,
          lead_owner,
          first_name: fullName,
          email_id: data.raw_data.email?.trim() || null,
          province: provinces.length ? provinces[0].name : null,
          first_reach_at: dayjs(data.database_created_at)
            .utc()
            .format("YYYY-MM-DD HH:mm:ss")
        };

        if (leadData.phone && leadData.province) {
          leadData.qualification_status = "Qualified";
          leadData.qualified_on = leadData.first_reach_at;
          leadData.qualified_by = lead_owner;
        }

        const notes = [];
        if (data.raw_data.join_date) {
          notes.push({
            note: "Join Date: " + data.raw_data.join_date
          });
        }

        if (data.raw_data.demand) {
          notes.push({
            note: "Demand: " + data.raw_data.demand,
            type: "Products of Interest"
          });
        }

        if (data.raw_data.diamond_note) {
          notes.push({
            note: "Diamond: " + data.raw_data.diamond_note,
            type: "Products of Interest"
          });
        }

        if (data.raw_data.company) {
          notes.push({
            note: "Company: " + data.raw_data.company,
            type: "Customer Persona"
          });
        }
        if (data.raw_data.title) {
          notes.push({
            note: "Job Title: " + data.raw_data.title,
            type: "Customer Persona"
          });
        }
        if (data.raw_data.role) {
          notes.push({
            note: "Role: " + data.raw_data.role,
            type: "Customer Persona"
          });
        }
        if (data.raw_data.guests) {
          notes.push({
            note: "Guests: " + data.raw_data.guests,
            type: "Store Visit"
          });
        }
        if (data.raw_data.note) {
          notes.push({
            note: "Additional Notes: " + data.raw_data.note,
            type: "Other"
          });
        }

        if (notes.length) {
          leadData.notes = notes;
        }
        return leadData;
      };

      const lead = await this.getOrCreateLead(phone, dataBuilder);
      if (lead) {
        await contactService.processWebsiteContact(data, lead, source);
        // An existing lead is not rebuilt, so a promotion booking (e.g. the product page voucher)
        // would otherwise leave no trace on it: add it to the lead's timeline and notify the owner.
        if (!isNewLead && data.raw_data.promotion_id) {
          await this.commentPromotionBooking(lead, data.raw_data);
        }
      }
    } catch (e) {
      Sentry.captureException(e);
      return;
    }
  }

  async commentPromotionBooking(lead, rawData) {
    const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
    const lines = [`Website: ${escape(rawData.note || rawData.message || rawData.promotion_id)}`];
    if (rawData.name) lines.push(`Tên khách nhập: ${escape(rawData.name)}`);
    if (rawData.demand) lines.push(`Sản phẩm quan tâm: ${escape(rawData.demand)}`);
    if (rawData.location) lines.push(`Tỉnh/Thành phố: ${escape(rawData.location)}`);
    await this.frappeClient.createComment({
      referenceDoctype: this.doctype,
      referenceName: lead.name,
      content: lines.join("<br>"),
      mentionPerson: lead.lead_owner || ""
    });
  }

  async processCallLogLead(data) {
    const contactService = new ContactService(this.env);
    const initialPhone = data.type === "Incoming" ? data.from : data.to;

    if (!initialPhone) return;

    const phone = normalizeToStandardFormat(initialPhone);
    const source = await this.getLeadSource("CallLog");
    if (!source) {
      return;
    }

    const dataBuilder = async () => {
      return {
        doctype: this.doctype,
        source,
        phone,
        first_name: phone,
        lead_owner: data.agent || this.defaultLeadOwner,
        first_reach_at: dayjs(data.start_time)
          .utc()
          .format("YYYY-MM-DD HH:mm:ss")
      };
    };

    const lead = await this.getOrCreateLead(phone, dataBuilder);
    if (lead) {
      await contactService.processCallLogContact(data, lead, source);
    }
  }

  static async syncCallLogLead(env) {
    const leadService = new LeadService(env);
    const timeThreshold = dayjs()
      .utc()
      .subtract(10, "minutes")
      .format("YYYY-MM-DD HH:mm:ss");
    const callLogs = await leadService.frappeClient.getList("Call Log", {
      filters: [
        ["creation", ">=", timeThreshold],
        ["type", "=", "Incoming"]
      ]
    });
    for (const callLog of callLogs) {
      await leadService.processCallLogLead(callLog);
    }
  }

  async syncLeadsToDatabase(options = {}) {
    const { isSyncType = LeadService.SYNC_TYPE_AUTO, minutesBack = 10 } =
      options;
    const kv = this.env.FN_KV;
    const KV_KEY = "lead_sync:last_date";
    const toDate = dayjs().utc().format("YYYY-MM-DD HH:mm:ss");
    let fromDate;

    if (isSyncType === LeadService.SYNC_TYPE_AUTO) {
      const lastDate = await kv.get(KV_KEY);
      fromDate =
        lastDate ||
        dayjs()
          .utc()
          .subtract(minutesBack, "minutes")
          .format("YYYY-MM-DD HH:mm:ss");
    } else {
      fromDate = dayjs()
        .utc()
        .subtract(minutesBack, "minutes")
        .format("YYYY-MM-DD HH:mm:ss");
    }

    try {
      const leads = await fetchLeadsFromERP(
        this.frappeClient,
        this.doctype,
        fromDate,
        toDate,
        LeadService.ERPNEXT_PAGE_SIZE
      );
      if (Array.isArray(leads) && leads.length > 0) {
        await saveLeadsToDatabase(this.db, leads);
      }

      if (isSyncType === LeadService.SYNC_TYPE_AUTO) {
        await kv.put(KV_KEY, toDate);
      }
    } catch (error) {
      Sentry.captureException(error);
      // Handle when cronjon failed in 1 hour => we need to update the last date to the current date
      if (
        isSyncType === LeadService.SYNC_TYPE_AUTO &&
        dayjs(toDate).diff(dayjs(await kv.get(KV_KEY)), "hour") >= 1
      ) {
        await kv.put(KV_KEY, toDate);
      }
    }
  }

  static async cronSyncLeadsToDatabase(env) {
    const syncService = new LeadService(env);
    return await syncService.syncLeadsToDatabase({
      minutesBack: 10,
      isSyncType: LeadService.SYNC_TYPE_AUTO
    });
  }
}
