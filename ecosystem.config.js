'use strict';

module.exports = {
  apps: [
    {
      name: 'api_pppoe_mikrotik',
      cwd: '/opt/api_pppoe_mikrotik',
      script: 'start.sh',
      interpreter: '/bin/bash',
      env: {
        NODE_ENV: 'production',
        PORT: 3201,
        HOST: '0.0.0.0',
        NODE_BIN: '/usr/bin/node',
      },
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000,
      watch: false,
    },
  ],
};
