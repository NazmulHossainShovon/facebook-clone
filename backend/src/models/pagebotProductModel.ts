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
  /**
   * One mark per order stock change already made to this product and not yet tidied up: the mark
   * is added in the same database step as the change, so after a crash we can tell whether it
   * happened (G21, see stockMoves.ts). Usually empty.
   */
  stockMarks?: { move: mongoose.Types.ObjectId; line: number }[];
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
    stockMarks: { type: [{ _id: false, move: Schema.Types.ObjectId, line: Number }], default: undefined, select: false },
  },
  { timestamps: true }
);

// Home's out-of-stock and low-stock lists
pagebotProductSchema.index({ shopId: 1, active: 1, stock: 1 });

export const PagebotProduct = mongoose.model<IPagebotProduct>(
  "PagebotProduct",
  pagebotProductSchema
);
