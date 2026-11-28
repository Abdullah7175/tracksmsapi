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
      kill_timeout: 30000,
      listen_timeout: 10000,
      shutdown_with_message: true,
    },
  ],
};
