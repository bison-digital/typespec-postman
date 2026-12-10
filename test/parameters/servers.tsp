import "@typespec/http";

using Http;

@service(#{ title: "Regions" })
@server("https://{region}.example.test", "The regional API", { region: Region })
namespace RegionsFixture;

enum Region { @encodedName("application/json", "eu-west") euWest, usEast }

@route("/widgets") @get op list(@query region: Region): void;
