module.exports = {
  apps: [
    {
      name: "api-instance-1",
      script: "build/index.js",
      instances: 1,
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: "production",
        PORT: 4001,
        FLAGPILOT_TRACK_WORKER: "true",
      },
    },
    {
      name: "api-instance-2",
      script: "build/index.js",
      instances: 1,
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: "production",
        PORT: 4002,
        FLAGPILOT_TRACK_WORKER: "false",
      },
    },
    {
      name: "api-instance-3",
      script: "build/index.js",
      instances: 1,
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: "production",
        PORT: 4003,
        FLAGPILOT_TRACK_WORKER: "false",
      },
    },
  ],
};
