import { Body, Controller, Delete, Get, Param, Patch, Post, Version } from '@nestjs/common';

const USERS = 'users';

@Controller(USERS)
export class UsersController {
  @Get()
  findAll() {
    return [];
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return { id };
  }

  @Post()
  create(@Body() body: unknown) {
    return body;
  }

  @Patch(':id')
  @Version(['1', '2'])
  update(@Param('id') id: string) {
    return { id };
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return { id };
  }
}
