using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using MimeKit.Text;

namespace Payroll.API.Services;

public static partial class IncomingMailContent
{
    // Display conversion only. The decoded MIME text stays unchanged in BodyText.
    // Email quote prefixes have structure; arbitrary greater-than signs and the
    // candidate's own asterisks are ordinary text, rather than Markdown input.
    public static string PlainTextHtml(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var lines = text.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n').Split('\n');
        var html = new StringBuilder();
        var depth = 0;
        var history = false;
        var headerLines = 0;
        for (var index = 0; index < lines.Length; index++)
        {
            var line = lines[index];
            var quote = ReadQuoteLine(line);
            var quoted = quote.Depth > 0 && (history || CoherentQuoteRun(lines, index));
            if (line.Length == 0 && depth > 0) { html.Append("<div><br></div>"); continue; }
            var target = quoted ? quote.Depth : 0;
            while (depth > target) { html.Append("</blockquote>"); depth--; }
            while (depth < target) { html.Append("<blockquote>"); depth++; }
            var content = quoted ? quote.Text : line;
            var safe = WebUtility.HtmlEncode(content);
            if (quoted)
            {
                // Gmail's plain MIME alternative represents original rich-text
                // emphasis as *value*. Restore this small convention only inside
                // established quoted history, never across lines or for HTML/links.
                safe = Regex.Replace(safe, @"(?<![\p{L}\p{N}*\\])\*(?<value>[^\s*](?:[^*\r\n]{0,198}[^\s*])?)\*(?![\p{L}\p{N}*])", "<strong>${value}</strong>");
            }
            html.Append("<div>").Append(safe.Length == 0 ? "<br>" : safe).Append("</div>");
            if (quoted) { history = true; continue; }
            var trimmed = line.Trim();
            var beginsHeader = trimmed.StartsWith("On ", StringComparison.OrdinalIgnoreCase);
            if (beginsHeader) headerLines = 3;
            var closesHeader = headerLines > 0 && trimmed.EndsWith("wrote:", StringComparison.OrdinalIgnoreCase);
            if (trimmed.Length > 0) history = closesHeader;
            if (!beginsHeader && headerLines > 0) headerLines--;
        }
        while (depth-- > 0) html.Append("</blockquote>");
        return html.ToString();
    }

    private static (int Depth, string Text, bool Spaced) ReadQuoteLine(string line)
    {
        var position = 0;
        while (position < line.Length && line[position] is ' ' or '\t') position++;
        var depth = 0;
        var spaced = false;
        while (position < line.Length && line[position] == '>' && depth < 20)
        {
            if (position + 1 < line.Length && line[position + 1] is not (' ' or '\t' or '>')) break;
            depth++; position++;
            if (position == line.Length) { spaced = true; break; }
            if (line[position] is ' ' or '\t') { spaced = true; position++; }
        }
        return (depth, line[position..], spaced);
    }

    private static bool CoherentQuoteRun(string[] lines, int start)
    {
        var meaningful = 0;
        var prose = false;
        for (var index = start; index < Math.Min(lines.Length, start + 32); index++)
        {
            var quote = ReadQuoteLine(lines[index]);
            if (quote.Depth == 0 || !quote.Spaced) break;
            var content = quote.Text.Trim();
            if (content.Length == 0) continue;
            meaningful++;
            if (!Regex.IsMatch(content, @"^(?:[=<>]|[-+]?\s*[\d₹$€£])")) prose = true;
            if (meaningful >= 2 && prose) return true;
        }
        return false;
    }

    private static string HtmlPlainText(string html)
    {
        using var reader = new StringReader(html);
        var tokenizer = new HtmlTokenizer(reader) { DecodeCharacterReferences = true };
        var output = new StringBuilder();
        var line = new StringBuilder();
        var quotes = 0;
        var pre = 0;
        var lists = new Stack<(bool Ordered, int Count)>();
        var anchors = new Stack<string?>();
        void Flush(bool force = false)
        {
            if (line.Length == 0 && !force) return;
            if (quotes > 0) output.Append(new string('>', Math.Min(quotes, 20))).Append(line.Length > 0 ? " " : "");
            output.Append(line.ToString().TrimEnd(' ', '\t')).Append('\n');
            line.Clear();
        }
        while (tokenizer.ReadNextToken(out var token))
        {
            if (token is HtmlDataToken data)
            {
                var value = data.Data;
                if (pre > 0)
                {
                    var pieces = value.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n').Split('\n');
                    for (var index = 0; index < pieces.Length; index++) { if (index > 0) Flush(true); line.Append(pieces[index]); }
                }
                else
                {
                    value = Regex.Replace(value, @"\s+", " ");
                    line.Append(line.Length == 0 ? value.TrimStart() : value);
                }
                continue;
            }
            if (token is not HtmlTagToken tag) continue;
            var name = tag.Name.ToLowerInvariant();
            if (name == "blockquote") { Flush(); quotes = Math.Max(0, quotes + (tag.IsEndTag ? -1 : 1)); }
            else if (name == "pre") { Flush(); pre = Math.Max(0, pre + (tag.IsEndTag ? -1 : 1)); }
            else if (name == "br") Flush(true);
            else if (name is "p" or "div" or "tr" or "h1" or "h2" or "h3" or "h4" or "hr") Flush();
            else if (name is "td" or "th") { if (tag.IsEndTag) line.Append('\t'); }
            else if (name is "ul" or "ol")
            {
                Flush();
                if (tag.IsEndTag) { if (lists.Count > 0) lists.Pop(); }
                else lists.Push((name == "ol", 0));
            }
            else if (name == "li")
            {
                Flush();
                if (!tag.IsEndTag)
                {
                    if (lists.TryPop(out var list)) { list.Count++; lists.Push(list); line.Append(list.Ordered ? list.Count + ". " : "- "); }
                    else line.Append("- ");
                }
            }
            else if (name == "a")
            {
                if (!tag.IsEndTag) anchors.Push(tag.Attributes.TryGetValue(HtmlAttributeId.Href, out var linkAttribute) ? linkAttribute.Value : null);
                else if (anchors.TryPop(out var href) && !string.IsNullOrWhiteSpace(href) && !line.ToString().Contains(href, StringComparison.OrdinalIgnoreCase))
                    line.Append(" (").Append(href).Append(')');
            }
        }
        Flush();
        return output.ToString().Trim();
    }
}
