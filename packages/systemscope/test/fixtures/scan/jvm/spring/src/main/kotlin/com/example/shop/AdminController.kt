package com.example.shop

import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController

@RestController
@RequestMapping("${ApiPaths.ADMIN}/stats")
class AdminController(private val service: StatsService) {

    @GetMapping(value = ["/daily", "/today"])
    fun daily(): Stats = service.daily()

    @GetMapping("/v/\${api.version}")
    fun version(): String = "v"
}
