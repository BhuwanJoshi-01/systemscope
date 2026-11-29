import { All, Controller as Ctrl, Get } from '@nestjs/common';

@Ctrl({ path: ['admin', 'staff'], version: '2' })
export class AdminController {
  @Get('stats')
  stats() {
    return {};
  }

  @All('proxy/*')
  proxy() {
    return {};
  }
}
