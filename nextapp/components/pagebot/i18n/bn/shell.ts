// Bangla for the shell area, keyed by the English text (see ../index.tsx).

export const shell: Record<string, string> = {
  // Menu (PagebotSidebar.tsx)
  Home: "হোম",
  Inbox: "ইনবক্স",
  Orders: "অর্ডার",
  Products: "প্রোডাক্ট",
  "Test the bot": "বট টেস্ট করুন",
  Test: "টেস্ট",
  "Settings & Facebook": "সেটিংস ও ফেসবুক",
  Settings: "সেটিংস",
  waiting: "অপেক্ষায়",
  "Bot on": "বট চালু",
  "Bot off": "বট বন্ধ",
  "⚠️ Page needs reconnecting": "⚠️ পেজ আবার কানেক্ট করতে হবে",
  "No Page connected": "কোনো পেজ কানেক্ট করা নেই",
  "All shops": "সব শপ",
  "All apps": "সব অ্যাপ",
  "Log out": "লগ আউট",
  "Log out on all devices": "সব ডিভাইস থেকে লগ আউট",
  "Change password": "পাসওয়ার্ড বদলান",
  "Log out on all devices?": "সব ডিভাইস থেকে লগ আউট করবেন?",
  "Every phone and computer logged in to this account is logged out, this one too. You can log in again right after.":
    "এই অ্যাকাউন্টে লগ ইন করা সব ফোন আর কম্পিউটার থেকে লগ আউট হবে, এটা থেকেও। পরে আবার লগ ইন করতে পারবেন।",
  "Log out everywhere": "সব জায়গা থেকে লগ আউট",
  "Could not log out the other devices. Please try again.": "অন্য ডিভাইসগুলো থেকে লগ আউট করা গেল না। আবার চেষ্টা করুন।",
  Language: "ভাষা",
  "Account menu": "অ্যাকাউন্ট মেনু",
  "Close menu": "মেনু বন্ধ করুন",

  // Shops list (app/pagebot/page.tsx)
  "Your shops": "আপনার শপ",
  "Each shop is one Facebook Page. Add your products and business details, connect the Page, and the AI answers customers on Messenger and takes orders.":
    "প্রতিটি শপ মানে একটি ফেসবুক পেজ। আপনার প্রোডাক্ট আর ব্যবসার তথ্য দিন, পেজ কানেক্ট করুন, তারপর AI মেসেঞ্জারে কাস্টমারদের উত্তর দেবে আর অর্ডার নেবে।",
  "Shop name, e.g. Nusrat's Fashion House": "শপের নাম, যেমন Nusrat's Fashion House",
  "Creating…": "তৈরি হচ্ছে…",
  "Create shop": "শপ তৈরি করুন",
  "Just want to try the AI? Create": "শুধু AI-টা চেষ্টা করে দেখতে চান? তৈরি করুন",
  ", a small fictional clothing shop with 8 products, delivery charges and policies, and chat with it in the Test Playground.":
    ", একটি ছোট কাল্পনিক কাপড়ের শপ, যেখানে 8টি প্রোডাক্ট, ডেলিভারি চার্জ আর নিয়মকানুন আছে। তারপর বট টেস্টে এর সাথে চ্যাট করুন।",
  "Reset the demo shop?": "ডেমো শপ রিসেট করবেন?",
  "This replaces your existing demo shop, with its test orders and chats.": "এতে আপনার আগের ডেমো শপ, তার টেস্ট অর্ডার আর চ্যাটসহ, নতুন করে বদলে যাবে।",
  "Reset demo shop": "ডেমো শপ রিসেট করুন",
  "Create demo shop": "ডেমো শপ তৈরি করুন",
  "No shops yet. Create one above to get started.": "এখনো কোনো শপ নেই। শুরু করতে ওপরে একটি তৈরি করুন।",
  "⚠️ Facebook Page needs reconnecting": "⚠️ ফেসবুক পেজ আবার কানেক্ট করতে হবে",
  "Connected to “{page}”": "“{page}” পেজে কানেক্ট করা আছে",
  "Facebook Page not connected": "ফেসবুক পেজ কানেক্ট করা নেই",

  // Facebook login return (app/pagebot/facebook-callback/page.tsx)
  "Facebook login was cancelled. Nothing was connected.": "ফেসবুক লগইন বাতিল হয়েছে। কিছুই কানেক্ট হয়নি।",
  "Facebook login failed.": "ফেসবুক লগইন হয়নি।",
  "This page is opened by Facebook after you click “Connect with Facebook”.":
    "আপনি “ফেসবুক দিয়ে কানেক্ট করুন” চাপার পর ফেসবুক নিজেই এই পেজটি খোলে।",
  "This Facebook login has expired. Go back to the shop and click “Connect with Facebook” again.":
    "এই ফেসবুক লগইনের মেয়াদ শেষ। শপে ফিরে গিয়ে আবার “ফেসবুক দিয়ে কানেক্ট করুন” চাপুন।",
  "Connect a Facebook Page": "ফেসবুক পেজ কানেক্ট করুন",
  "Getting your Pages from Facebook…": "ফেসবুক থেকে আপনার পেজগুলো আনা হচ্ছে…",
  "Facebook didn't share any Page. Click “Connect with Facebook” again and, in the Facebook window, choose your Page and allow everything PageBot asks for.":
    "ফেসবুক কোনো পেজ দেয়নি। আবার “ফেসবুক দিয়ে কানেক্ট করুন” চাপুন, তারপর ফেসবুকের উইন্ডোতে আপনার পেজটি বেছে নিন আর PageBot যা যা চায় সব অনুমতি দিন।",
  "Choose the Page PageBot should answer on:": "কোন পেজে PageBot উত্তর দেবে, বেছে নিন:",
  "Your role on this Page can't send messages": "এই পেজে আপনার রোল দিয়ে মেসেজ পাঠানো যায় না",
  "Already connected to another shop": "অন্য একটি শপে আগেই কানেক্ট করা আছে",
  "ID {id}": "ID {id}",
  "Connecting…": "কানেক্ট হচ্ছে…",
  Connect: "কানেক্ট করুন",
  "Back to the shop": "শপে ফিরে যান",
};
