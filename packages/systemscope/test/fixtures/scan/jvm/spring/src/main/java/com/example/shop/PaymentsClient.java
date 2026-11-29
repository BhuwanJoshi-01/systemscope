package com.example.shop;

import org.springframework.cloud.openfeign.FeignClient;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;

@FeignClient(name = "payments", url = "${payments.url}")
public interface PaymentsClient {
    @PostMapping("/charges")
    Charge charge(@RequestBody ChargeRequest request);
}
