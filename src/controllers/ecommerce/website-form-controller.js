import Ecommerce from "services/ecommerce";

export default class WebsiteFormController {
  static async create(ctx) {
    const data = await ctx.req.json();
    const formService = new Ecommerce.FormService(ctx.env);
    const result = await formService.create(data);
    if (result.duplicate) {
      return ctx.json({ error: "duplicate_promotion_lead", message: "This phone number has already been registered for this promotion." }, 409);
    }
    return ctx.json(result, 201);
  }
}
