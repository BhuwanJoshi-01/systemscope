package com.example.shop;

import com.example.shop.api.OrdersApi;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class OrdersController implements OrdersApi {
    public Order getOrder(String orderId) {
        return null;
    }

    public Order createOrder(Order order) {
        return order;
    }
}
