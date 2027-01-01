// Bangla for the settings area, keyed by the English text (see ../index.tsx).
// The INFO_TOPICS headings ("Payment:" …) are typed into the owner's business information, so their Bangla must
// keep the ending ":" (the page checks for the heading without it, in English or Bangla).

export const settings: Record<string, string> = {
  Settings: "সেটিংস",
  "Everything the bot knows about your shop comes from here and Products.": "আপনার শপ সম্পর্কে বট যা জানে, সব এখান থেকে আর প্রোডাক্ট থেকে আসে।",
  "Not saved: {error}": "সেভ হয়নি: {error}",
  "Settings saved": "সেটিংস সেভ হয়েছে",

  // Bot on / off
  "Bot answers customers": "বট কাস্টমারদের উত্তর দেয়",
  "On: it answers Messenger chats on “{page}”.": "চালু: বট “{page}” পেজের মেসেঞ্জার চ্যাটের উত্তর দিচ্ছে।",
  "On, but no working Facebook Page is connected yet (see below).": "চালু, কিন্তু এখনো কোনো সচল ফেসবুক পেজ কানেক্ট করা নেই (নিচে দেখুন)।",
  "Off: customers' messages wait in the Inbox for you.": "বন্ধ: কাস্টমারদের মেসেজ ইনবক্সে আপনার জন্য অপেক্ষা করছে।",
  "Turn the bot off?": "বট বন্ধ করবেন?",
  "It stops answering customers on Messenger. Their messages still arrive here in the Inbox, for you to answer.":
    "বট মেসেঞ্জারে কাস্টমারদের উত্তর দেওয়া বন্ধ করবে। তাদের মেসেজ তবুও এখানে ইনবক্সে আসবে, আপনি উত্তর দেবেন।",
  "Turn off": "বন্ধ করুন",
  "The bot is answering customers": "বট কাস্টমারদের উত্তর দিচ্ছে",
  "The bot is off": "বট বন্ধ",

  // About your shop
  "About your shop": "আপনার শপ সম্পর্কে",
  "The bot only states facts written here or in Products. Anything else goes to you.":
    "বট শুধু এখানে বা প্রোডাক্টে লেখা তথ্যই বলে। এর বাইরের প্রশ্ন আপনার কাছে আসবে।",
  "Shop name": "শপের নাম",
  "Business information": "ব্যবসার তথ্য",
  "Write everything a customer might ask about, for example:\nPayment:\n- Cash on delivery. Outside Dhaka, ৳120 delivery charge in advance by bKash 017XXXXXXXX.\nExchange & refund:\n- Exchange within 3 days if the size doesn't fit. No refunds.":
    "কাস্টমার যা যা জানতে চাইতে পারে সব লিখুন, যেমন:\nপেমেন্ট:\n- ক্যাশ অন ডেলিভারি। ঢাকার বাইরে ৳120 ডেলিভারি চার্জ আগে বিকাশে দিতে হবে 017XXXXXXXX।\nএক্সচেঞ্জ ও রিফান্ড:\n- সাইজ না মিললে 3 দিনের মধ্যে এক্সচেঞ্জ। রিফান্ড নেই।",
  "Write a little more: the bot needs at least a few lines ({n}/{min}).": "আরেকটু লিখুন: বটের জন্য অন্তত কয়েক লাইন দরকার ({n}/{min})।",
  "Good start": "ভালো শুরু",
  "Customers often ask about these. Tap one to add it:": "কাস্টমাররা প্রায়ই এগুলো জানতে চায়। যোগ করতে একটায় চাপ দিন:",
  // Topic chips: label, heading typed into the text, hint
  Payment: "পেমেন্ট",
  "Payment:": "পেমেন্ট:",
  "cash on delivery, bKash number, advance outside Dhaka": "ক্যাশ অন ডেলিভারি, বিকাশ নম্বর, ঢাকার বাইরে অগ্রিম",
  "Exchange & refund": "এক্সচেঞ্জ ও রিফান্ড",
  "Exchange & refund:": "এক্সচেঞ্জ ও রিফান্ড:",
  "how many days, who pays delivery": "কত দিনের মধ্যে, ডেলিভারি চার্জ কে দেবে",
  "Size guide": "সাইজ গাইড",
  "Size guide:": "সাইজ গাইড:",
  "chest and length for each size": "প্রতিটি সাইজের বুক আর লম্বা মাপ",
  "Opening hours": "কখন খোলা",
  "We reply:": "আমরা উত্তর দিই:",
  "e.g. 10am to 10pm every day": "যেমন প্রতিদিন সকাল 10টা থেকে রাত 10টা",
  "Shop location": "শপের ঠিকানা",
  "Location:": "ঠিকানা:",
  "online only, or the showroom address": "শুধু অনলাইন, নাকি শোরুমের ঠিকানা",

  // Delivery and orders
  "Delivery and orders": "ডেলিভারি ও অর্ডার",
  "Delivery charge inside Dhaka (৳)": "ঢাকার ভেতরে ডেলিভারি চার্জ (৳)",
  "Delivery charge outside Dhaka (৳)": "ঢাকার বাইরে ডেলিভারি চার্জ (৳)",
  "Delivery time": "ডেলিভারির সময়",
  "Inside Dhaka 1–2 days, outside Dhaka 3–5 days": "ঢাকার ভেতরে 1–2 দিন, ঢাকার বাইরে 3–5 দিন",
  "Most pieces of one item per order": "এক অর্ডারে একটি প্রোডাক্ট সর্বোচ্চ কয় পিস",
  "Bigger orders are passed to you instead of being placed by the bot, so one customer can't hold all your stock.":
    "এর বেশি হলে বট অর্ডার নেবে না, আপনার কাছে পাঠাবে, যাতে একজন কাস্টমার সব স্টক আটকে রাখতে না পারে।",

  // How the bot talks (the saved tone stays English; only the labels are Bangla)
  "How the bot talks": "বট কীভাবে কথা বলবে",
  "Ready-made styles": "রেডিমেড স্টাইল",
  "Warm, says 'apu'": "আন্তরিক, 'আপু' বলে",
  "Friendly and casual": "বন্ধুর মতো, সহজ",
  Formal: "ফর্মাল",
  "Your own": "আপনার নিজের",
  "In your words": "আপনার ভাষায়",
  "Warm and polite. Call women customers 'apu'. Keep replies short.": "আন্তরিক ও ভদ্র। মেয়ে কাস্টমারদের 'আপু' বলবে। উত্তর ছোট রাখবে।",

  // Save bar
  "You have unsaved changes.": "আপনার সেভ না করা পরিবর্তন আছে।",
  Undo: "আগের মতো করুন",

  // Facebook Page
  "Facebook Page": "ফেসবুক পেজ",
  "Connected to “{page}”": "“{page}” পেজে কানেক্ট হয়েছে",
  "Opening Facebook…": "ফেসবুক খোলা হচ্ছে…",
  "Disconnect this Facebook Page?": "এই ফেসবুক পেজ ডিসকানেক্ট করবেন?",
  "The bot stops answering on it. Chats and orders stay here, and you can connect it again later.":
    "বট এই পেজে আর উত্তর দেবে না। চ্যাট আর অর্ডার এখানেই থাকবে, পরে আবার কানেক্ট করতে পারবেন।",
  Disconnect: "ডিসকানেক্ট",
  "Facebook Page disconnected": "ফেসবুক পেজ ডিসকানেক্ট হয়েছে",
  "The bot can't reply on “{page}” any more.": "বট আর “{page}” পেজে উত্তর দিতে পারছে না।",
  "Facebook stopped accepting this Page's access on {date}.": "{date} তারিখে ফেসবুক এই পেজের অ্যাক্সেস নেওয়া বন্ধ করেছে।",
  "Facebook stopped accepting this Page's access.": "ফেসবুক এই পেজের অ্যাক্সেস নেওয়া বন্ধ করেছে।",
  "This happens when the Page admin changes their Facebook password, loses their role on the Page, or removes the app. Customer messages are still saved in the Inbox for 7 days. Someone who manages the Page can also connect it to another PageBot shop now. Connect it again below.":
    "পেজের অ্যাডমিন ফেসবুক পাসওয়ার্ড বদলালে, পেজে তার রোল চলে গেলে বা অ্যাপটি সরিয়ে দিলে এমন হয়। কাস্টমারের মেসেজ 7 দিন পর্যন্ত ইনবক্সে সেভ থাকবে। পেজ চালান এমন কেউ এখন এটি অন্য কোনো PageBot শপেও কানেক্ট করতে পারেন। নিচে আবার কানেক্ট করুন।",
  "This shop no longer has its Facebook Page.": "এই শপের সাথে এখন আর ফেসবুক পেজটি নেই।",
  "Your chats and orders are still here.": "আপনার চ্যাট আর অর্ডার এখানেই আছে।",
  "Connected on {date}": "{date} তারিখে কানেক্ট হয়েছে",
  Connected: "কানেক্ট করা আছে",
  "Switch Page": "পেজ বদলান",
  "Log in with the Facebook account that manages your Page, choose the Page, and the bot starts answering its Messenger chats.":
    "যে ফেসবুক অ্যাকাউন্ট দিয়ে পেজ চালান সেটা দিয়ে লগইন করে পেজটি বেছে নিন, তারপর বট সেই পেজের মেসেঞ্জার চ্যাটের উত্তর দেওয়া শুরু করবে।",
  "Connect again with Facebook": "ফেসবুক দিয়ে আবার কানেক্ট করুন",
  "Connect with Facebook": "ফেসবুক দিয়ে কানেক্ট করুন",
  "Developer details": "ডেভেলপারদের জন্য তথ্য",
  "Webhook URL for the Meta app dashboard (must be public HTTPS, e.g. through a Cloudflare Tunnel or ngrok):":
    "Meta অ্যাপ ড্যাশবোর্ডের জন্য Webhook URL (পাবলিক HTTPS হতে হবে, যেমন Cloudflare Tunnel বা ngrok দিয়ে):",
  "Until the Meta app passes App Review, only people with a role on the app (admins, developers, testers) get AI replies. Other customers' messages just land in the normal Page inbox.":
    "Meta অ্যাপ App Review পাস না করা পর্যন্ত শুধু অ্যাপে রোল আছে এমন মানুষরাই (অ্যাডমিন, ডেভেলপার, টেস্টার) AI উত্তর পাবেন। অন্য কাস্টমারদের মেসেজ সাধারণ পেজ ইনবক্সে যাবে।",
  "For testing: paste the Page ID and a Page access token from your Meta app (see the README).":
    "টেস্ট করার জন্য: আপনার Meta অ্যাপ থেকে Page ID আর একটি Page access token পেস্ট করুন (README দেখুন)।",
  "Page ID": "Page ID",
  "e.g. {id}": "যেমন {id}",
  "Page access token": "Page access token",
  "Connecting…": "কানেক্ট হচ্ছে…",

  // Delete
  "Delete this shop": "এই শপ মুছে ফেলুন",
  "Deletes its products, chats and orders. This can't be undone.": "এর প্রোডাক্ট, চ্যাট আর অর্ডার সব মুছে যাবে। এটা আর ফেরানো যাবে না।",
  "Delete shop": "শপ মুছে ফেলুন",
  "Delete “{name}”?": "“{name}” মুছে ফেলবেন?",
  "All its products, chats and orders are deleted, and the bot stops answering on its Page. This can't be undone.":
    "এর সব প্রোডাক্ট, চ্যাট আর অর্ডার মুছে যাবে, আর বট এর পেজে উত্তর দেওয়া বন্ধ করবে। এটা আর ফেরানো যাবে না।",
};
