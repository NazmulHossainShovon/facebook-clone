// Bangla used across screens: alerts, time, dialogs, shared words (see ../index.tsx).

export const common: Record<string, string> = {
  // Alerts (live/ShopLive.tsx, live/AlertsCard.tsx)
  "{n} new orders": "{n}টি নতুন অর্ডার",
  "New order #{code}": "নতুন অর্ডার #{code}",
  "{name} needs your reply": "{name} আপনার উত্তরের অপেক্ষায়",
  "A customer": "একজন কাস্টমার",
  "This is how alerts look.": "অ্যালার্ট এভাবে দেখাবে।",
  "Alerts on this device": "এই ডিভাইসে অ্যালার্ট",
  "When a new order comes in or a chat needs you, while PageBot is open in a tab (even in the background).":
    "নতুন অর্ডার এলে বা কোনো চ্যাটে আপনাকে দরকার হলে, যতক্ষণ PageBot কোনো ট্যাবে খোলা থাকে (পেছনে থাকলেও)।",
  "● Live: updates arrive the moment they happen.": "● লাইভ: কিছু ঘটলেই সাথে সাথে দেখাবে।",
  "Connecting for live updates… (until then, the page checks every 30 seconds)": "লাইভ আপডেটের জন্য যুক্ত হচ্ছে… (ততক্ষণ পেজটি প্রতি 30 সেকেন্ডে দেখে নেবে)",
  "Play a sound": "শব্দ বাজাবে",
  "Show a notification": "নোটিফিকেশন দেখাবে",
  "This browser can't show notifications.": "এই ব্রাউজারে নোটিফিকেশন দেখানো যায় না।",
  "Blocked in this browser. Allow notifications for this site in the browser's settings.": "এই ব্রাউজারে বন্ধ করা আছে। ব্রাউজারের সেটিংসে এই সাইটের নোটিফিকেশন চালু করুন।",
  "The browser will ask you to allow it.": "ব্রাউজার আপনার অনুমতি চাইবে।",
  "Shown when you're on another tab or app.": "আপনি অন্য ট্যাব বা অ্যাপে থাকলে দেখাবে।",
  Allow: "অনুমতি দিন",
  "Try an alert": "একটা অ্যালার্ট দেখুন",

  // Time (types.ts timeAgo)
  "just now": "এইমাত্র",
  "{n} min ago": "{n} মিনিট আগে",
  "{n} h ago": "{n} ঘণ্টা আগে",
  yesterday: "গতকাল",
  "{n} days ago": "{n} দিন আগে",
  Today: "আজ",
  Yesterday: "গতকাল",

  // Dialogs and shared buttons (ui/dialogs.tsx, unsaved.ts)
  OK: "ঠিক আছে",
  Cancel: "বাতিল",
  Close: "বন্ধ করুন",
  Save: "সেভ করুন",
  "Saving…": "সেভ হচ্ছে…",
  Delete: "মুছে ফেলুন",
  Edit: "এডিট",
  Done: "শেষ",
  "Loading…": "লোড হচ্ছে…",
  "See all": "সব দেখুন",
  "Copy this link": "লিংকটি কপি করুন",
  Copy: "কপি",
  "Copied": "কপি হয়েছে",
  "Leave without saving?": "সেভ না করেই চলে যাবেন?",
  "You have unsaved changes on this page. They will be lost.": "এই পেজে সেভ না করা পরিবর্তন আছে। চলে গেলে সেগুলো হারিয়ে যাবে।",
  Leave: "ছেড়ে যান",
  Stay: "থাকুন",
  Link: "লিংক",
};
