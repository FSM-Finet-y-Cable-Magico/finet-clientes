import { Module } from '@nestjs/common';
import { G8IntegracionService } from './g8-integracion.service.js';
import { G8InternoService } from './g8-interno.service.js';

@Module({
  providers: [G8IntegracionService, G8InternoService],
  exports: [G8IntegracionService, G8InternoService],
})
export class G8IntegracionModule {}
