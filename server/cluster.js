import cluster from 'node:cluster';
import os from 'node:os';

const workers = Math.max(2, Math.min(Number(process.env.WEB_CONCURRENCY || os.cpus().length), 4));

if (cluster.isPrimary) {
  console.log(`[Cluster] Primary ${process.pid} spawning ${workers} stateless worker instances...`);
  for (let i = 0; i < workers; i++) {
    cluster.fork({ INSTANCE_ID: `paras-worker-${i + 1}` });
  }
  cluster.on('exit', (worker, code) => {
    console.warn(`[Cluster] Worker ${worker.process.pid} exited (code=${code}); restarting...`);
    cluster.fork();
  });
} else {
  await import('./index.js');
}
