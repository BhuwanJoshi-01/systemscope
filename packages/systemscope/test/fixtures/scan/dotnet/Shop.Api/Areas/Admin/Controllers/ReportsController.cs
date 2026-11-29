using Microsoft.AspNetCore.Mvc;

namespace Shop.Api.Areas.Admin.Controllers;

[Area("Admin")]
[Route("[area]/reports")]
public class ReportsController : Controller
{
    [HttpGet("{year}")]
    public IActionResult ByYear(int year) => View();
}
