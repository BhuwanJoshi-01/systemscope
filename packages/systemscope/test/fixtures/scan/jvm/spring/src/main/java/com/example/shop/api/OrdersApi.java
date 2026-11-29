package com.example.shop.api;

import org.springframework.web.bind.annotation.*;

@RequestMapping("${api.prefix:/api}")
public interface OrdersApi {

    @GetMapping("/orders/{orderId}")
    Order getOrder(@PathVariable("orderId") String orderId);

    @PostMapping("/orders")
    Order createOrder(@RequestBody Order order);
}
