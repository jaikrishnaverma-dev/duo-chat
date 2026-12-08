module.exports = {
  apps: [
    {
      name: 'duo',
      script: './server/dist/index.js',
      cwd: '/opt/duo',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
