import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Let phones on the home Wi-Fi use the dev server (e.g. http://192.168.0.103:3000).
  allowedDevOrigins: ['192.168.*.*', '10.*.*.*'],
  partialPrefetching: true,
  // ffmpeg-static ships a binary; keep it out of the bundle and ship the file
  // with the render function.
  serverExternalPackages: ['ffmpeg-static'],
  outputFileTracingIncludes: {
    '/api/render': ['./node_modules/ffmpeg-static/ffmpeg'],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
