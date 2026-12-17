/**
 * The extensions a host hands to a handler and runs (PHP, CGI, server-side includes, a page, and
 * Apache's type maps, image maps and send-as-is files, which Debian's Apache maps by name),
 * as one pattern for both the places that judge a name: public/.htaccess serves no file named
 * with one in any part of its name, and the upload API (StrapiMimeTypes) stores none, so the API
 * never keeps a file the server would run or refuse.
 */
export const RUN_EXTENSIONS =
  "php\\d*|phtml?|pht|phar|phps|pgif|shtml?|inc|cgi|pl|py|sh|asp|aspx|jsp|html?|xhtml|var|map|asis";
