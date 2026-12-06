import { Global, Module } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { NeonRealtimeService } from './neon-realtime.service.js';

@Global()
@Module({
  providers: [DatabaseService, NeonRealtimeService],
  exports: [DatabaseService, NeonRealtimeService],
})
export class DatabaseModule {}
