import mongoose, { Document, Schema } from "mongoose";

export interface IPagebotProduct extends Document {
  _id: mongoose.Types.ObjectId;
  shopId: mongoose.Types.ObjectId;
  name: string;
  description: string;
  /** Price in BDT. Orders always take the price from here, never from the AI. */
  price: number;
  sizes: string[];
  colors: string[];
  /** Pieces in stock. With variantStock this is kept equal to its sum. */
  stock: number;
  /**
   * Optional stock per size/color. When the list is not empty it decides: a size/color that is not
   * listed counts as sold out. Size or color is "" when the product has none.
   */
  variantStock: { size: string; color: string; stock: number }[];
  imageUrls: string[];
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const pagebotProductSchema = new Schema<IPagebotProduct>(
  {
    shopId: { type: Schema.Types.ObjectId, required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    price: { type: Number, required: true, min: 0 },
    sizes: { type: [String], default: [] },
    colors: { type: [String], default: [] },
    stock: { type: Number, default: 0, min: 0 },
    variantStock: {
      type: [
        {
          _id: false,
          size: { type: String, default: "" },
          color: { type: String, default: "" },
          stock: { type: Number, default: 0, min: 0 },
        },
      ],
      default: [],
    },
    imageUrls: { type: [String], default: [] },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const PagebotProduct = mongoose.model<IPagebotProduct>(
  "PagebotProduct",
  pagebotProductSchema
);
