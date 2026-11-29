package com.example.shop;

import java.util.List;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping(ApiPaths.PRODUCTS)
public class ProductController {

    @GetMapping
    public List<Product> list() {
        return List.of();
    }

    @GetMapping("/{id:\\d+}")
    public Product get(@PathVariable long id) {
        return null;
    }

    @PostMapping(consumes = "application/json")
    public Product create(@RequestBody Product product) {
        return product;
    }

    @RequestMapping(value = {"/{id}", "/by-id/{id}"}, method = {RequestMethod.PUT, RequestMethod.PATCH})
    public Product update(@PathVariable long id) {
        return null;
    }

    @DeleteMapping(path = "/{id}")
    public void delete(@PathVariable long id) {}
}
