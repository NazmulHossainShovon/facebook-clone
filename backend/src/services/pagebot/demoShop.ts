import { IPagebotShop, PagebotShop } from "../../models/pagebotShopModel";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { PagebotConversation, PagebotMessage } from "../../models/pagebotConversationModel";
import { PagebotOrder } from "../../models/pagebotOrderModel";

/**
 * A small fictional shop for testing the AI without Facebook. Used by the dashboard's
 * "Create demo shop" button and by `npm run seed:pagebot`.
 */

export const DEMO_SHOP_NAME = "Nilachol Fashion (Demo)";

export const businessInfo = `Nilachol Fashion is an online-only women's clothing shop in Dhaka (no physical showroom).
We reply to messages from 10am to 10pm, every day.

Payment:
- Inside Dhaka: cash on delivery.
- Outside Dhaka: the delivery charge (৳130) must be paid in advance by bKash to 01700-000000 (personal), the rest is cash on delivery. Send the bKash transaction ID after paying.

Exchange & refund:
- Exchange within 3 days of delivery if the size doesn't fit or the product is damaged. The product must be unused with the tag on.
- For a size exchange the customer pays the delivery charge again. For a damaged product we pay it.
- No cash refunds.

Size guide (kurti and three-piece, chest measurement):
- M: 38 inch, L: 40 inch, XL: 42 inch, XXL: 44 inch.
- Kurti length is 44-46 inch.

Other:
- All cotton items are made in Bangladesh. Colors may look slightly different on phone screens.
- No wholesale for now.
- Customers can check the product in front of the delivery person before paying (inside Dhaka only).`;

export const products = [
  {
    name: "Block Print Cotton Kurti",
    description: "Soft cotton, hand block print, 3/4 sleeves, side pockets. Good for daily and office wear.",
    price: 850,
    sizes: ["M", "L", "XL", "XXL"],
    colors: ["Red", "Navy Blue", "Mustard"],
    stock: 12,
  },
  {
    name: "Embroidered Linen Kurti",
    description: "Linen blend with neck embroidery, full sleeves. Slightly see-through in light colors.",
    price: 1250,
    sizes: ["M", "L", "XL"],
    colors: ["Off White", "Peach"],
    stock: 5,
  },
  {
    name: "Printed Georgette Kurti",
    description: "Light georgette with digital print and inner lining. Party and casual wear.",
    price: 990,
    sizes: ["M", "L", "XL"],
    colors: ["Black", "Maroon"],
    stock: 0,
  },
  {
    name: "Cotton Three-Piece (Unstitched)",
    description: "Unstitched three-piece: printed cotton kameez fabric 2.5 yards, salwar fabric 2.5 yards, cotton orna. Free size.",
    price: 1450,
    sizes: [],
    colors: ["Green", "Pink", "Sky Blue"],
    stock: 8,
  },
  {
    name: "Ready-made Lawn Three-Piece",
    description: "Stitched Pakistani-style lawn three-piece with chiffon orna.",
    price: 2350,
    sizes: ["M", "L", "XL"],
    colors: ["Lavender", "White"],
    stock: 4,
  },
  {
    name: "Tangail Cotton Saree",
    description: "Handloom Tangail cotton saree, 12 haat, without blouse piece. Comfortable for daily wear.",
    price: 1800,
    sizes: [],
    colors: ["Red-White", "Blue-White"],
    stock: 6,
  },
  {
    name: "Jamdani Half Silk Saree",
    description: "Half silk jamdani saree with blouse piece. For weddings and festivals.",
    price: 4500,
    sizes: [],
    colors: ["Maroon", "Golden"],
    stock: 2,
  },
  {
    name: "Jersey Hijab",
    description: "Stretchy jersey hijab, 180 x 70 cm, does not need pins.",
    price: 350,
    sizes: [],
    colors: ["Black", "Beige", "Grey", "Navy Blue"],
    stock: 30,
  },
];

/** Deletes the owner's previous demo shop (with its products, chats and orders) and creates a fresh one. */
export async function createDemoShop(ownerId: string): Promise<IPagebotShop> {
  const old = await PagebotShop.find({ ownerId, name: DEMO_SHOP_NAME });
  for (const previous of old) {
    await Promise.all([
      PagebotProduct.deleteMany({ shopId: previous._id }),
      PagebotMessage.deleteMany({ shopId: previous._id }),
      PagebotConversation.deleteMany({ shopId: previous._id }),
      PagebotOrder.deleteMany({ shopId: previous._id }),
      PagebotShop.deleteOne({ _id: previous._id }),
    ]);
  }

  const shop = await PagebotShop.create({
    ownerId,
    name: DEMO_SHOP_NAME,
    businessInfo,
    tone: "Warm and polite, like a helpful shop assistant. Call women customers 'apu'. Keep replies short. Reply in the same language and script the customer uses (Bangla, Banglish or English).",
    deliveryChargeInsideDhaka: 70,
    deliveryChargeOutsideDhaka: 130,
    deliveryTimeInfo: "Inside Dhaka 1-2 days, outside Dhaka 3-5 days (Fridays excluded)",
    botEnabled: true,
  });
  await PagebotProduct.insertMany(products.map((p) => ({ ...p, shopId: shop._id })));
  return shop;
}
