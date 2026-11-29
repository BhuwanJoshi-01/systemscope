package com.example.shop;

import org.springframework.web.bind.annotation.*;

@RestController
public class ProductControllerTest {
    @GetMapping("/only-in-tests")
    public String test() { return ""; }
}
