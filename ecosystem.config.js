module.exports = {
  apps: [
    {
      name: 'tracksmsapi',
      script: 'src/index.js',
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '700M',
      env: {
        NODE_ENV: 'production',
      },
      error_file: './logs/pm2-error.log',
      out_file: './logs/pm2-out.log',
      merge_logs: true,
      time: true,
      // Allow Chromium to flush LocalAuth before kill (keeps WhatsApp linked across restarts)
      kill_timeout: 60000,
      listen_timeout: 20000,
      wait_ready: false,
      shutdown_with_message: true,
    },
  ],
};
