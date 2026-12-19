/**
 * Creates (or recreates) the fictional demo shop for a user, from the command line.
 * The dashboard's "Create demo shop" button does the same for whoever is logged in.
 *
 *   npm run seed:pagebot -- you@example.com
 *
 * Running it again deletes that user's previous demo shop, with its orders and chats, and starts fresh.
 */
import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { UserModel } from "../models/userModel";
import { createDemoShop, DEMO_SHOP_NAME, products } from "../services/pagebot/demoShop";

async function main() {
  const email = (process.argv[2] || process.env.PAGEBOT_DEMO_EMAIL || "").trim().toLowerCase();
  if (!email) {
    console.error("Usage: npm run seed:pagebot -- you@example.com   (the email you log in with)");
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI || "");

  const user = await UserModel.findOne({ email });
  if (!user) {
    console.error(`No user with email ${email}. Sign up on the dashboard first, then run this again.`);
    process.exit(1);
  }
  const shop = await createDemoShop(String(user._id));

  console.log(`Created "${DEMO_SHOP_NAME}" with ${products.length} products for ${email}.`);
  console.log(`Playground: http://localhost:3000/pagebot/${shop._id}/playground`);
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
