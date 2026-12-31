// Bangla for the inbox area, keyed by the English text (see ../index.tsx).

export const inbox: Record<string, string> = {
  // Page header and errors (app/pagebot/[shopId]/inbox/page.tsx)
  Inbox: "ইনবক্স",
  "Replying here or on Facebook pauses the bot for that customer.": "এখানে বা ফেসবুকে উত্তর দিলে ওই কাস্টমারের জন্য বট থেমে যায়।",
  "Stopped refreshing: {error}. Reload the page.": "রিফ্রেশ বন্ধ হয়ে গেছে: {error}। পেজটি রিলোড করুন।",
  "Couldn't refresh ({error}). Trying again…": "রিফ্রেশ করা যায়নি ({error})। আবার চেষ্টা করা হচ্ছে…",
  "That chat wasn't found.": "চ্যাটটি পাওয়া যায়নি।",
  "The connection dropped, so it's not clear the reply was sent. Check the chat above before sending it again.":
    "কানেকশন কেটে গেছে, তাই উত্তরটি গেছে কিনা নিশ্চিত না। আবার পাঠানোর আগে ওপরের চ্যাটটি দেখে নিন।",

  // Chat list
  "Search name or phone": "নাম বা ফোন নম্বর খুঁজুন",
  "Search chats": "চ্যাট খুঁজুন",
  "Clear search": "খোঁজা মুছুন",
  "Show chats": "চ্যাট দেখান",
  All: "সব",
  "Needs you": "আপনাকে দরকার",
  "Bot handling": "বট দেখছে",
  Paused: "থামানো",
  Loading: "লোড হচ্ছে",
  "No chats match “{q}”.": "“{q}” এর সাথে মেলে এমন কোনো চ্যাট নেই।",
  "All caught up. Nothing needs you right now.": "সব দেখা শেষ। এখন আপনাকে কিছু করতে হবে না।",
  "No chats yet. When customers message your Facebook Page, they show up here.":
    "এখনো কোনো চ্যাট নেই। কাস্টমাররা আপনার ফেসবুক পেজে মেসেজ দিলে এখানে দেখাবে।",
  "No chats here.": "এখানে কোনো চ্যাট নেই।",
  "Customer {id}": "কাস্টমার {id}",
  "AI error: needs you": "AI সমস্যা: আপনাকে দরকার",
  "Bot stopped: off-topic": "বট থেমেছে: অপ্রাসঙ্গিক মেসেজ",
  "Bot paused": "বট থামানো",
  "From ad": "বিজ্ঞাপন থেকে",
  "From link": "লিংক থেকে",
  "Load older chats": "পুরোনো চ্যাট দেখুন",

  // The open chat
  "Pick a chat to read it and reply.": "পড়তে ও উত্তর দিতে একটি চ্যাট বেছে নিন।",
  "Back to chats": "চ্যাটে ফিরে যান",
  "{name}: show customer and orders": "{name}: কাস্টমার ও অর্ডার দেখুন",
  "Bot replies": "বট উত্তর দেবে",
  Bot: "বট",
  "The AI couldn't answer the last message (often the Gemini quota ran out). The customer was told the team will reply. Please answer them; the bot tries again on their next message.":
    "শেষ মেসেজের উত্তর AI দিতে পারেনি (প্রায়ই Gemini কোটা শেষ হয়ে গেলে এমন হয়)। কাস্টমারকে জানানো হয়েছে যে টিম উত্তর দেবে। অনুগ্রহ করে উত্তর দিন; কাস্টমারের পরের মেসেজে বট আবার চেষ্টা করবে।",
  "The bot passed this chat to you: {reason}": "বট এই চ্যাটটি আপনাকে দিয়েছে: {reason}",
  "The bot passed this chat to you.": "বট এই চ্যাটটি আপনাকে দিয়েছে।",
  "The bot stopped after 3 off-topic messages in a row. Turn it back on if this is a real customer.":
    "পরপর 3টি অপ্রাসঙ্গিক মেসেজের পর বট থেমে গেছে। এটি আসল কাস্টমার হলে বট আবার চালু করুন।",
  "Paused because you replied. The bot takes over again if the customer writes after {time}.":
    "আপনি উত্তর দিয়েছেন তাই থামানো। {time} এর পরে কাস্টমার লিখলে বট আবার দায়িত্ব নেবে।",
  "Keep it off": "বন্ধই রাখুন",
  "Load earlier messages": "আগের মেসেজ দেখুন",
  "Customer edited an earlier message: ": "কাস্টমার আগের একটি মেসেজ এডিট করেছেন: ",
  "⚠️ Not delivered: the customer never got this.": "⚠️ পৌঁছায়নি: কাস্টমার এটি পাননি।",
  edited: "এডিট করা",
  "edited · first said: “{text}”": "এডিট করা · আগে লিখেছিলেন: “{text}”",
  Customer: "কাস্টমার",
  PageBot: "PageBot",
  You: "আপনি",
  "Reply as the shop…": "শপের পক্ষ থেকে উত্তর লিখুন…",
  "Reply to the customer": "কাস্টমারকে উত্তর দিন",
  Send: "পাঠান",
  "Sending…": "পাঠানো হচ্ছে…",

  // Attachments in messages
  Photo: "ছবি",
  Video: "ভিডিও",
  "Voice message": "ভয়েস মেসেজ",
  File: "ফাইল",
  "{type} no longer stored (older than {days} days)": "{type} আর রাখা নেই ({days} দিনের বেশি পুরোনো)",
  "Opened from a link marked “{ref}”": "“{ref}” চিহ্নিত লিংক থেকে খোলা হয়েছে",
  "Came from the shop's ad": "শপের বিজ্ঞাপন থেকে এসেছেন",
  "Opened from the shop's link": "শপের লিংক থেকে খোলা হয়েছে",
  "Shared {type}": "শেয়ার করা {type}",

  // Customer panel (inbox/CustomerPanel.tsx)
  "Inside Dhaka": "ঢাকার ভেতরে",
  "Outside Dhaka": "ঢাকার বাইরে",
  "Orders from this chat": "এই চ্যাটের অর্ডার",
  "No orders yet.": "এখনো কোনো অর্ডার নেই।",
  New: "নতুন",
  Confirmed: "কনফার্মড",
  Shipped: "পাঠানো হয়েছে",
  Delivered: "ডেলিভারি হয়েছে",
  Returned: "ফেরত এসেছে",
  Cancelled: "বাতিল",

  // Saved replies (inbox/QuickReplies.tsx)
  "That reply is already saved.": "এই উত্তরটি আগেই সেভ করা আছে।",
  "Reply saved": "উত্তর সেভ হয়েছে",
  "Saved replies": "সেভ করা উত্তর",
  "Delete saved reply: {text}": "সেভ করা উত্তর মুছুন: {text}",
  "Delete this saved reply?": "এই সেভ করা উত্তরটি মুছে ফেলবেন?",
  "A reply you send often": "যে উত্তর আপনি প্রায়ই পাঠান",
  "New saved reply": "নতুন সেভ করা উত্তর",
  "That's the most ({max}). Delete one to add another.": "এর বেশি রাখা যাবে না ({max})। নতুন যোগ করতে একটি মুছুন।",
  "Save a reply": "উত্তর সেভ করুন",
};
