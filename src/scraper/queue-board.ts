import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import type { Queue } from 'bullmq';

// Bull Board 8 expects Queue.client. BullMQ 6 exposes it on the backend.
export class QueueBoard extends BullMQAdapter {
  constructor(
    private readonly source: Queue,
    options?: ConstructorParameters<typeof BullMQAdapter>[1],
  ) {
    super(source, options);
  }
  override getClient() {
    return this.source.getBackend().client;
  }
  override async getRedisInfo() {
    return (await this.getClient()).info();
  }
}
