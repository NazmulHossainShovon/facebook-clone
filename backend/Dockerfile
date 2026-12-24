# Production image for the backend API.
# Two stages: "build" compiles TypeScript, "runtime" contains only what's needed to run it.

# ---------- Stage 1: build ----------
FROM node:22-alpine AS build
WORKDIR /app

# Copy only the dependency lists first. Docker caches each step, so as long as
# package*.json are unchanged, the slow install step is reused on rebuilds.
COPY package.json package-lock.json ./
# --legacy-peer-deps: typegoose 11 declares support for mongoose 7.8 only, but we use mongoose 8.
# This installs exactly what package-lock.json says (the same mix that runs locally).
# Proper fix later: upgrade typegoose to 12, which supports mongoose 8.
RUN npm ci --legacy-peer-deps

# Now copy the source and compile TypeScript -> JavaScript in ./build
COPY tsconfig.json ./
COPY src ./src
# tsc needs more than Node's default ~1.5 GB heap for this project (googleapis, AWS SDK types...).
# 2.5 GB stays inside the 3 GB memory cap we give the build.
RUN NODE_OPTIONS=--max-old-space-size=2560 npm run build

# ---------- Stage 2: runtime ----------
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

# ffmpeg: PageBot turns customer videos into a few still frames (src/services/pagebot/videoFrames.ts).
# Without it the bot can only send small videos (up to 15 MB) to the AI whole.
RUN apk add --no-cache ffmpeg

# Install production dependencies only (no TypeScript, jest, eslint...): a smaller, safer image.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --legacy-peer-deps && npm cache clean --force

# Take only the compiled output from the build stage, plus runtime assets.
COPY --from=build /app/build ./build
COPY public ./public
COPY openapi ./openapi

# Don't run as root: if the app is ever compromised, the attacker has fewer rights.
USER node

EXPOSE 4000
CMD ["npm", "start"]
