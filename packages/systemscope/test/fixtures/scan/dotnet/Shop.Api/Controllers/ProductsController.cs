using Microsoft.AspNetCore.Mvc;

namespace Shop.Api.Controllers;

[ApiController]
[Route("api/[controller]")]
public class ProductsController : ControllerBase
{
    [HttpGet]
    public IActionResult List() => Ok();

    [HttpGet("{id:int}", Name = "GetProduct")]
    public IActionResult Get(int id) => Ok();

    [HttpPost]
    public async Task<IActionResult> Create(Product product) => Ok();

    [HttpPut("{id}")]
    [HttpPatch("{id}")]
    public IActionResult Update(int id) => Ok();

    [HttpDelete("~/api/admin/products/{id}")]
    public IActionResult Delete(int id) => Ok();

    [Route("[action]/{slug?}")]
    [HttpGet]
    public IActionResult Search(string? slug) => Ok();

    private void Helper() {}
}
