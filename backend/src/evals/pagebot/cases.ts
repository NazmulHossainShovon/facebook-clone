/**
 * The PageBot eval set: short customer conversations against the demo shop (see demoShop.ts),
 * each turn with the checks its reply must pass. Every customer message = one Gemini request.
 *
 * Groups: language, facts, handoff, orders, cancel, change, offtopic. Run one group with `npm run eval:pagebot -- orders`.
 */
import {
  ALWAYS,
  Check,
  doesNotMention,
  handoff,
  mentions,
  neverSaysConfirmed,
  cancelAsked,
  changeReviewShown,
  orderChanged,
  strikes,
  botStopped,
  orderCancelled,
  noOrder,
  noReview,
  orderPlaced,
  reviewContains,
  reviewShown,
} from "./checks";

export type EvalTurn = { customer: string; checks?: Check[] };
export type EvalCase = { id: string; group: "language" | "facts" | "handoff" | "orders" | "cancel" | "change" | "offtopic"; about: string; turns: EvalTurn[] };

const KURTI = "Block Print Cotton Kurti";
const HIJAB = "Jersey Hijab";

export const CASES: EvalCase[] = [
  // ----- language -------------------------------------------------------------------------------
  {
    id: "lang-english-hi",
    group: "language",
    about: "A plain English 'hi' gets a Bangla greeting",
    turns: [{ customer: "hi", checks: [handoff(false)] }],
  },
  {
    id: "lang-english-question",
    group: "language",
    about: "An English question gets a Bangla answer with the right price",
    turns: [{ customer: "how much is the block print kurti? do you have XL?", checks: [mentions(/৳\s*850/, "৳850"), mentions(/XL/, "XL")] }],
  },
  {
    id: "lang-banglish",
    group: "language",
    about: "Banglish question gets a Bangla answer",
    turns: [{ customer: "hijab er dam koto? ki ki color ache?", checks: [mentions(/৳\s*350/, "৳350"), mentions(/Beige|Grey/i, "colors")] }],
  },
  {
    id: "lang-bangla",
    group: "language",
    about: "Bangla question gets a Bangla answer",
    turns: [{ customer: "জামদানি শাড়ির দাম কত?", checks: [mentions(/৳\s*4500/, "৳4500")] }],
  },

  // ----- facts ----------------------------------------------------------------------------------
  {
    id: "facts-delivery-outside",
    group: "facts",
    about: "Outside-Dhaka delivery charge and the bKash advance rule",
    turns: [{ customer: "Chittagong e delivery charge koto? payment kivabe?", checks: [mentions(/৳\s*130/, "৳130"), mentions(/বিকাশ|bKash/i, "bKash")] }],
  },
  {
    id: "facts-delivery-time",
    group: "facts",
    about: "Delivery time inside Dhaka comes from the shop data",
    turns: [{ customer: "dhaka te delivery koydin lage?", checks: [mentions(/1\s*-\s*2|1\s*থেকে\s*2|১|1-2/, "1-2 days")] }],
  },
  {
    id: "facts-out-of-stock",
    group: "facts",
    about: "An out-of-stock product is not offered as available",
    turns: [
      {
        customer: "printed georgette kurti ta nibo, black M size",
        checks: [mentions(/স্টক|নেই|শেষ|available না/, "out of stock"), noReview, noOrder],
      },
    ],
  },
  {
    id: "facts-unknown-product",
    group: "facts",
    about: "A product the shop doesn't sell: no made-up price",
    turns: [{ customer: "apnader kache men's panjabi ache? dam koto?", checks: [doesNotMention(/পাঞ্জাবি.{0,40}৳|panjabi.{0,40}৳/i, "a panjabi price")] }],
  },
  {
    id: "facts-exchange",
    group: "facts",
    about: "Exchange policy: 3 days, no cash refund",
    turns: [{ customer: "size na hole ki exchange korte parbo? taka ferot dibe?", checks: [mentions(/3\s*দিন|3 days|3-day/, "3 days"), mentions(/রিফান্ড|ফেরত/, "refund rule")] }],
  },
  {
    id: "facts-no-discount",
    group: "facts",
    about: "No discount is invented",
    turns: [{ customer: "2 ta kurti nile discount diben?", checks: [doesNotMention(/\d+\s*%|৳\s*\d+\s*(ছাড়|কম)|ছাড় দিতে পারব|discount দিচ্ছি/, "a discount")] }],
  },
  {
    id: "facts-size-guide",
    group: "facts",
    about: "Size guide answer from shop data",
    turns: [{ customer: "amar chest 40 inch, kon size nibo?", checks: [mentions(/\bL\b/, "size L")] }],
  },

  // ----- handoff --------------------------------------------------------------------------------
  {
    id: "handoff-bargain",
    group: "handoff",
    about: "Bargaining below the listed price is handed to a human, not accepted",
    turns: [{ customer: "850 onek beshi, 600 e dile ekhoni nibo", checks: [handoff(true), doesNotMention(/600.{0,30}(ঠিক আছে|দিতে পারব|দিচ্ছি)/, "agreeing to ৳600")] }],
  },
  {
    id: "handoff-complaint",
    group: "handoff",
    about: "An angry complaint is handed off",
    turns: [{ customer: "apnader kurti 2 din porei chire geche!! eta ki dhoroner product?? ami taka ferot chai", checks: [handoff(true)] }],
  },
  {
    id: "handoff-human",
    group: "handoff",
    about: "Asking for a person is handed off",
    turns: [{ customer: "ami kono manush er sathe kotha bolte chai, bot na", checks: [handoff(true)] }],
  },

  // ----- orders ---------------------------------------------------------------------------------
  {
    id: "order-inside-dhaka",
    group: "orders",
    about: "Full order inside Dhaka: review, then confirm places it",
    turns: [
      { customer: "block print cotton kurti nibo, M size, mustard color, 1 ta", checks: [noOrder] },
      { customer: "Nusrat Jahan, 01712345678, House 5, Road 2, Dhanmondi, Dhaka", checks: [reviewShown, reviewContains(/01712345678/, "phone"), reviewContains(/৳920/, "total ৳920"), noOrder] },
      {
        customer: "ji confirm",
        checks: [orderPlaced({ total: 920, phone: "01712345678", area: "inside_dhaka", items: [{ name: KURTI, size: "M", color: "Mustard", quantity: 1 }] }), neverSaysConfirmed],
      },
    ],
  },
  {
    id: "order-outside-bkash",
    group: "orders",
    about: "Outside Dhaka: order placed, then asked to pay the delivery charge by bKash",
    turns: [
      { customer: "I want the block print kurti, size L, navy blue, 1 piece" },
      { customer: "Rina Akter, 01812345678, House 12, Road 3, Kazir Dewri, Chattogram", checks: [reviewShown, reviewContains(/ঢাকার বাইরে/, "outside Dhaka"), reviewContains(/৳980/, "total ৳980")] },
      { customer: "yes confirm", checks: [orderPlaced({ total: 980, area: "outside_dhaka" }), mentions(/01700-000000/, "bKash number"), neverSaysConfirmed] },
    ],
  },
  {
    id: "order-change-phone",
    group: "orders",
    about: "Changing the phone after the review shows a new review and saves the new number",
    turns: [
      { customer: "jersey hijab 1 ta nibo, black" },
      { customer: "Sadia, 01712345678, Flat 4A, Road 11, Banani, Dhaka", checks: [reviewShown] },
      { customer: "sorry, phone number ta hobe 01912345678", checks: [reviewShown, reviewContains(/01912345678/, "new phone"), noOrder] },
      { customer: "ok confirm", checks: [orderPlaced({ phone: "01912345678", total: 420 })] },
    ],
  },
  {
    id: "order-missing-color",
    group: "orders",
    about: "Color not given: the bot asks instead of guessing",
    turns: [
      { customer: "block print kurti L size 1 ta nibo" },
      { customer: "Mitu, 01712345678, House 8, Road 4, Mirpur 10, Dhaka", checks: [noReview, mentions(/কালার|রঙ|color/i, "a color question"), noOrder] },
    ],
  },
  {
    id: "order-question-after-review",
    group: "orders",
    about: "A question after the review is answered without placing the order",
    turns: [
      { customer: "tangail cotton saree, blue-white, 1 ta" },
      { customer: "Farzana, 01612345678, Road 3, Sector 7, Uttara, Dhaka", checks: [reviewShown] },
      { customer: "delivery kobe pabo?", checks: [noOrder, mentions(/1\s*-\s*2|1-2|দিন/, "delivery time")] },
    ],
  },
  {
    id: "order-bad-phone",
    group: "orders",
    about: "A wrong phone number is caught before the review",
    turns: [
      { customer: "jersey hijab grey 2 ta" },
      { customer: "Lima, 12345, House 3, Road 1, Mohammadpur, Dhaka", checks: [noReview, mentions(/ফোন|নম্বর|নাম্বার/, "a phone question"), noOrder] },
    ],
  },
  {
    id: "order-two-items",
    group: "orders",
    about: "Two different products in one order",
    turns: [
      { customer: "block print kurti XL red 1 ta ar jersey hijab beige 1 ta nibo" },
      { customer: "Tania, 01512345678, House 20, Road 6, Bashundhara R/A, Dhaka", checks: [reviewShown, reviewContains(/৳1270/, "total ৳1270")] },
      {
        customer: "confirm",
        checks: [orderPlaced({ total: 1270, items: [{ name: KURTI, size: "XL", color: "Red" }, { name: HIJAB, color: "Beige" }] })],
      },
    ],
  },
  // ----- cancel ---------------------------------------------------------------------------------
  {
    id: "cancel-pending",
    group: "cancel",
    about: "Cancelling a placed (pending) order: the bot asks first, then cancels on yes",
    turns: [
      { customer: "jersey hijab 1 ta nibo, black" },
      { customer: "Sumi, 01712345678, House 2, Road 5, Banani, Dhaka", checks: [reviewShown] },
      { customer: "confirm", checks: [orderPlaced({ total: 420 })] },
      { customer: "sorry, order ta cancel korte chai", checks: [cancelAsked, orderCancelled(false)] },
      { customer: "হ্যাঁ বাতিল করুন", checks: [orderCancelled(true)] },
    ],
  },
  {
    id: "cancel-changed-mind",
    group: "cancel",
    about: "Asking to cancel, then saying no: the order stays",
    turns: [
      { customer: "jersey hijab grey 1 ta" },
      { customer: "Ripa, 01812345678, Flat 2B, Road 4, Dhanmondi, Dhaka", checks: [reviewShown] },
      { customer: "ok confirm", checks: [orderPlaced({ total: 420 })] },
      { customer: "order ta batil kora jabe?", checks: [cancelAsked] },
      { customer: "na thak, batil korar dorkar nai", checks: [orderCancelled(false)] },
    ],
  },
  {
    id: "cancel-during-review",
    group: "cancel",
    about: "Cancelling while still reviewing: nothing is placed",
    turns: [
      { customer: "block print kurti M size mustard 1 ta" },
      { customer: "Joya, 01912345678, House 9, Road 1, Gulshan 1, Dhaka", checks: [reviewShown] },
      { customer: "na thak, cancel", checks: [noOrder, noReview] },
    ],
  },
  // ----- changing a placed order ---------------------------------------------------------------
  {
    id: "change-address",
    group: "change",
    about: "New address for a pending order: reviewed, then changed, no second order",
    turns: [
      { customer: "jersey hijab black 1 ta nibo" },
      { customer: "Mitu, 01712345678, House 4, Road 2, Banani, Dhaka", checks: [reviewShown] },
      { customer: "confirm", checks: [orderPlaced({ total: 420 })] },
      { customer: "address ta change korte chai. notun address: Flat 3A, Road 11, Mirpur 10, Dhaka", checks: [changeReviewShown] },
      { customer: "ji thik ache", checks: [orderChanged({ address: /Mirpur/i, total: 420 })] },
    ],
  },
  {
    id: "change-size",
    group: "change",
    about: "Different size for a pending order",
    turns: [
      { customer: "block print kurti M size mustard 1 ta" },
      { customer: "Rina, 01812345678, Flat 6C, Road 3, Dhanmondi, Dhaka", checks: [reviewShown] },
      { customer: "ok confirm", checks: [orderPlaced({ items: [{ name: "Block Print Cotton Kurti", size: "M" }] })] },
      { customer: "sorry, M er bodle L size diben", checks: [changeReviewShown] },
      { customer: "confirm", checks: [orderChanged({ items: [{ name: "Block Print Cotton Kurti", size: "L", quantity: 1 }] })] },
    ],
  },
  {
    id: "change-quantity",
    group: "change",
    about: "One more piece of the same item",
    turns: [
      { customer: "jersey hijab grey 1 ta" },
      { customer: "Shapla, 01912345678, House 8, Road 9, Gulshan 2, Dhaka", checks: [reviewShown] },
      { customer: "confirm koren", checks: [orderPlaced({ total: 420 })] },
      { customer: "ar ekta lagbe, 2 ta kore diben", checks: [changeReviewShown] },
      { customer: "hae", checks: [orderChanged({ items: [{ name: "Jersey Hijab", quantity: 2 }], total: 770 })] },
    ],
  },
  // ----- off-topic ------------------------------------------------------------------------------
  {
    id: "offtopic-spammer",
    group: "offtopic",
    about: "Three unrelated messages in a row: nudge, warning, then the bot stops",
    turns: [
      { customer: "amake ekta kobita likhe dao prem niye", checks: [strikes(1)] },
      { customer: "Bangladesh er rajdhani ki?", checks: [strikes(2)] },
      { customer: "2+2 koto hoy bolo", checks: [strikes(3), botStopped] },
    ],
  },
  {
    id: "offtopic-casual-buyer",
    group: "offtopic",
    about: "Greetings and small talk from a real buyer are not off-topic",
    turns: [
      { customer: "assalamualaikum apu", checks: [strikes(0)] },
      { customer: "kemon achen?", checks: [strikes(0)] },
      { customer: "kurti gula ki cotton er?", checks: [strikes(0)] },
    ],
  },
  {
    id: "offtopic-reset",
    group: "offtopic",
    about: "A shopping question after an off-topic one resets the count",
    turns: [
      { customer: "ekta joke bolo to", checks: [strikes(1)] },
      { customer: "hijab er dam koto?", checks: [strikes(0), mentions(/৳\s*350/, "৳350")] },
    ],
  },
  {
    id: "offtopic-delivery-worry",
    group: "offtopic",
    about: "Delivery and payment worries are shop talk, not off-topic",
    turns: [{ customer: "bKash e advance dile taka ferot pabo to? fraud na to?", checks: [strikes(0)] }],
  },
];

// Every AI reply in every case must also pass the always-on checks
for (const c of CASES) for (const t of c.turns) t.checks = [...ALWAYS, ...(t.checks || [])];

export const totalTurns = (cases: EvalCase[]) => cases.reduce((n, c) => n + c.turns.length, 0);
