using System.Net;
using System.Text.RegularExpressions;
using MimeKit.Text;

namespace Payroll.API.Services;

// Parse mail HTML through MimeKit's existing HTML parser. An explicit tag/attribute
// allowlist excludes scripts, forms, inline handlers, CSS and every image source.
public static partial class IncomingMailContent
{
    public const int MaximumBodyBytes = 1024 * 1024;
    public const long MaximumFileBytes = 25L * 1024 * 1024;
    public const long MaximumTotalFileBytes = 25L * 1024 * 1024;
    public const int MaximumFiles = 20;
    private static readonly HashSet<string> Tags = new(StringComparer.OrdinalIgnoreCase)
        { "p", "br", "div", "span", "b", "strong", "i", "em", "u", "s", "ul", "ol", "li", "table", "thead", "tbody", "tr", "td", "th", "blockquote", "pre", "code", "h1", "h2", "h3", "h4", "hr", "a" };
    private static readonly HashSet<string> Suppressed = new(StringComparer.OrdinalIgnoreCase)
        { "script", "style", "iframe", "object", "embed", "form", "svg", "math", "head", "template" };

    public static string SafeHtml(string? html)
    {
        if (string.IsNullOrEmpty(html)) return "";
        var converter = new HtmlToHtml { HtmlTagCallback = (tag, writer) =>
        {
            if (!Tags.Contains(tag.TagName))
            {
                tag.DeleteTag = true;
                tag.DeleteEndTag = true;
                tag.SuppressInnerContent = Suppressed.Contains(tag.TagName);
                return;
            }
            tag.WriteTag(writer, false);
            if (tag.IsEndTag || !tag.TagName.Equals("a", StringComparison.OrdinalIgnoreCase)) return;
            if (tag.Attributes.TryGetValue(HtmlAttributeId.Href, out var href)
                && Uri.TryCreate(WebUtility.HtmlDecode(href.Value), UriKind.Absolute, out var url)
                && url.Scheme is "http" or "https" or "mailto")
            {
                writer.WriteAttribute(HtmlAttributeId.Href, url.AbsoluteUri);
                writer.WriteAttribute("rel", "noopener noreferrer");
                writer.WriteAttribute("target", "_blank");
            }
        }};
        return converter.Convert(html);
    }

    public static string PlainText(string? html)
    {
        return string.IsNullOrEmpty(html) ? "" : HtmlPlainText(SafeHtml(html));
    }
    public static string SafeFileName(string? name, string fallback)
    {
        var value = (name ?? "").Replace('\\', '/');
        value = value[(value.LastIndexOf('/') + 1)..];
        value = new string(value.Where(character => !char.IsControl(character)).ToArray()).Trim();
        if (value.Length == 0) value = fallback;
        return value.Length > 180 ? value[..180] : value;
    }

    internal sealed class BoundedMemoryStream(long limit) : MemoryStream
    {
        private void Check(int count) { if (Position + count > limit) throw new IncomingMailFileRejectedException("The incoming file exceeds the permitted size limit."); }
        public override void Write(byte[] buffer, int offset, int count) { Check(count); base.Write(buffer, offset, count); }
        public override void Write(ReadOnlySpan<byte> buffer) { Check(buffer.Length); base.Write(buffer); }
        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken token) { Check(count); return base.WriteAsync(buffer, offset, count, token); }
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken token = default) { Check(buffer.Length); return base.WriteAsync(buffer, token); }
    }
}

public sealed class IncomingMailFileRejectedException(string message) : InvalidOperationException(message) { }
