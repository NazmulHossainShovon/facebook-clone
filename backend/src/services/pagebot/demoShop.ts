import { IPagebotShop, PagebotShop } from "../../models/pagebotShopModel";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { PagebotConversation, PagebotMessage } from "../../models/pagebotConversationModel";
import { deleteShopMedia } from "./mediaStore";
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

/**
 * Catalog photos: product-only photos (no people) of similar clothes, so photo matching can be tested
 * in the playground. Free photos from Pexels (pexels.com/license), about 100-250 KB at w=800.
 */
const pexels = (id: number) => `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&w=800`;

/**
 * Photos we edited ourselves (e.g. a Pexels photo with a small design change), served by the Next app
 * from nextapp/public/pagebot-demo. The backend downloads them like any other catalog photo.
 */
const ownPhoto = (file: string) => `${process.env.FRONTEND_URL || "http://localhost:3000"}/pagebot-demo/${file}`;

export const products = [
  {
    name: "Block Print Cotton Kurti",
    imageUrls: [pexels(19895954)],
    description: "Soft cotton, hand block print, 3/4 sleeves, side pockets. Good for daily and office wear.",
    price: 850,
    sizes: ["M", "L", "XL", "XXL"],
    colors: ["Red", "Navy Blue", "Mustard"],
    stock: 12,
  },
  {
    name: "Embroidered Linen Kurti",
    imageUrls: [pexels(13623433)],
    description: "Linen blend with neck embroidery, full sleeves. Slightly see-through in light colors.",
    price: 1250,
    sizes: ["M", "L", "XL"],
    colors: ["Off White", "Peach"],
    stock: 5,
  },
  {
    name: "Printed Georgette Kurti",
    imageUrls: [pexels(19895960)],
    description: "Light georgette with digital print and inner lining. Party and casual wear.",
    price: 990,
    sizes: ["M", "L", "XL"],
    colors: ["Black", "Maroon"],
    stock: 0,
  },
  {
    name: "Cotton Three-Piece (Unstitched)",
    imageUrls: [pexels(37608687)],
    description: "Unstitched three-piece: printed cotton kameez fabric 2.5 yards, salwar fabric 2.5 yards, cotton orna. Free size.",
    price: 1450,
    sizes: [],
    colors: ["Green", "Pink", "Sky Blue"],
    stock: 8,
  },
  {
    name: "Ready-made Lawn Three-Piece",
    imageUrls: [pexels(37608685)],
    description: "Stitched Pakistani-style lawn three-piece with chiffon orna.",
    price: 2350,
    sizes: ["M", "L", "XL"],
    colors: ["Lavender", "White"],
    stock: 4,
  },
  {
    name: "Tangail Cotton Saree",
    imageUrls: [pexels(39866194)],
    description: "Handloom Tangail cotton saree, 12 haat, without blouse piece. Comfortable for daily wear.",
    price: 1800,
    sizes: [],
    colors: ["Red-White", "Blue-White"],
    stock: 6,
  },
  {
    name: "Jamdani Half Silk Saree",
    imageUrls: [pexels(39866211)],
    description: "Half silk jamdani saree with blouse piece. For weddings and festivals.",
    price: 4500,
    sizes: [],
    colors: ["Maroon", "Golden"],
    stock: 2,
  },
  {
    name: "Jersey Hijab",
    imageUrls: [pexels(6070106)],
    description: "Stretchy jersey hijab, 180 x 70 cm, does not need pins.",
    price: 350,
    sizes: [],
    colors: ["Black", "Beige", "Grey", "Navy Blue"],
    stock: 30,
  },
  // Three black lookalikes, to test photo matching between similar designs (and more than 10 products)
  {
    name: "Stone Work Black Abaya",
    imageUrls: [pexels(39399650)],
    description: "Black abaya with a V neck, silver stone and thread work down the front and on the cuffs. Zip front.",
    price: 2450,
    sizes: ["52", "54", "56"],
    colors: ["Black"],
    stock: 8,
  },
  {
    name: "Butterfly Kaftan Abaya",
    imageUrls: [pexels(19895958)],
    description: "Plain black kaftan style abaya with wide butterfly sleeves and an elastic waist. Soft nida fabric.",
    price: 1850,
    sizes: ["52", "54", "56"],
    colors: ["Black"],
    stock: 12,
  },
  {
    name: "High Neck Black Abaya",
    imageUrls: [pexels(5507238)],
    description: "Plain black straight cut abaya with a high neck and shoulder cut-outs (wear with an inner).",
    price: 1650,
    sizes: ["52", "54", "56"],
    colors: ["Black"],
    stock: 6,
  },
  // Two near-twin black dresses from the same studio shoot (same hanger, backdrop and angle), to test
  // whether the AI can tell them apart by the design alone
  {
    name: "Mesh Sleeve Black Dress",
    imageUrls: [pexels(19895964)],
    description: "Plain black fitted knee-length dress, round neck, sheer mesh long sleeves.",
    price: 1550,
    sizes: ["M", "L", "XL"],
    colors: ["Black"],
    stock: 10,
  },
  {
    name: "Sequin Black Dress",
    imageUrls: [pexels(19895955)],
    description: "Black fitted knee-length party dress, sleeveless, sheer mesh yoke, sequins all over the body.",
    price: 1750,
    sizes: ["M", "L", "XL"],
    colors: ["Black"],
    stock: 7,
  },
  // The Mesh Sleeve Black Dress photo with 5 small pearl buttons added down the front: the hardest
  // lookalike, only that detail differs
  {
    name: "Pearl Button Black Dress",
    imageUrls: [ownPhoto("button-front-black-dress.jpg")],
    description: "Black fitted knee-length dress, round neck, sheer mesh long sleeves, 5 small pearl buttons down the front.",
    price: 1650,
    sizes: ["M", "L", "XL"],
    colors: ["Black"],
    stock: 9,
  },
];

/** The owner's demo shop is connected to a real Facebook Page, so the button won't wipe it. */
export class DemoShopConnectedError extends Error {
  constructor() {
    super("Your demo shop is connected to a Facebook Page. Disconnect the Page in its settings first, then reset it.");
  }
}

/**
 * Deletes the owner's previous demo shop (with its products, chats and orders) and creates a fresh one.
 *
 * Only a shop this function made (isDemo), still under the demo name and not connected to a Page is
 * replaced: a real shop that happens to share the name, or a demo shop the owner renamed and kept, is
 * never touched. Older demo shops made before the isDemo flag are left alone too.
 */
export async function createDemoShop(ownerId: string): Promise<IPagebotShop> {
  const old = await PagebotShop.find({ ownerId, name: DEMO_SHOP_NAME, isDemo: true });
  if (old.some((s) => s.fbPageId)) throw new DemoShopConnectedError();
  for (const previous of old) {
    await Promise.all([
      PagebotProduct.deleteMany({ shopId: previous._id }),
      PagebotMessage.deleteMany({ shopId: previous._id }),
      PagebotConversation.deleteMany({ shopId: previous._id }),
      PagebotOrder.deleteMany({ shopId: previous._id }),
      deleteShopMedia(previous._id),
    ]);
    // Last, and only if still not connected: a Page connected meanwhile keeps its shop record
    await PagebotShop.deleteOne({ _id: previous._id, isDemo: true, fbPageId: null });
  }

  const shop = await PagebotShop.create({
    ownerId,
    name: DEMO_SHOP_NAME,
    isDemo: true,
    businessInfo,
    tone: "Warm and polite, like a helpful shop assistant. Call women customers 'apu'. Keep replies short.",
    deliveryChargeInsideDhaka: 70,
    deliveryChargeOutsideDhaka: 130,
    deliveryTimeInfo: "Inside Dhaka 1-2 days, outside Dhaka 3-5 days (Fridays excluded)",
    botEnabled: true,
  });
  await PagebotProduct.insertMany(products.map((p) => ({ ...p, shopId: shop._id })));
  return shop;
}
