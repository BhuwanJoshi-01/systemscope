package books

import io.micronaut.http.annotation.Controller
import io.micronaut.http.annotation.Get
import io.micronaut.http.annotation.Post

@Controller("/books")
class BookController {

    @Get
    fun list(): List<Book> = emptyList()

    @Get(uri = "/{isbn}")
    fun get(isbn: String): Book? = null

    @Post
    fun save(book: Book): Book = book
}
