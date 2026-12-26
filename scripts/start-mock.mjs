// 以 mock 模式启动网关（离线假回答，便于开发 UI）
process.env.UPSTREAM = 'mock';
await import('../mock-server.js');
