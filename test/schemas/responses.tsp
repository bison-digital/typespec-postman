import "@typespec/http";

using Http;

/**
 * Responses whose checks follow what TypeSpec 1.18's `@typespec/openapi3` publishes: an enum member
 * renamed for JSON, checked as its encoded name, and a tuple, checked at exactly its length.
 */
@service(#{ title: "Bookshop" })
namespace Bookshop;

enum Stock {
  @encodedName("application/json", "backorder") delayed,
  inStock,
}

model Book {
  title: string;
  stock: Stock;

  /** The aisle the shelf stands in, and its row. */
  shelf: [string, int32];
}

@route("/books/{bookId}") @get op read(@path bookId: string): Book;
