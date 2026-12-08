# encoding: UTF-8
#
# Assistune static site builder.
#
# Zero dependencies: Ruby stdlib only (ERB + YAML). Reads templates from _src/
# and writes plain HTML into the repo root, which GitHub Pages serves as-is.
# Folders starting with "_" are not published by GitHub Pages (Jekyll).
#
#   ruby -E UTF-8:UTF-8 _src/build.rb
#
require 'erb'
require 'yaml'
require 'json'
require 'date'
require 'fileutils'
require_relative 'i18n'

Encoding.default_external = Encoding::UTF_8
Encoding.default_internal = Encoding::UTF_8

SRC  = File.expand_path(__dir__)
ROOT = File.expand_path('..', SRC)
SITE = 'https://assistune.com'.freeze

require 'digest'
# Cache-busting query for style.css / script.js.
ASSET_VERSION = Digest::SHA1.hexdigest(%w[style.css script.js].map { |f| File.read(File.join(ROOT, f)) }.join)[0, 8]

# ---------------------------------------------------------------- helpers ---

module Helpers
  def h(s)
    s.to_s.gsub('&', '&amp;').gsub('<', '&lt;').gsub('>', '&gt;').gsub('"', '&quot;').gsub("'", '&#39;')
  end

def abs(path)
  SITE + path
end

# Current page language ('tr' or 'en').
def lang
  (@page && @page['lang']) || 'tr'
end

def en?
  lang == 'en'
end

# Interface string for the current language.
def t(key)
  STRINGS.fetch(lang).fetch(key)
end

# Path of the same page in the other language (nil if there is none).
def alt_path
  @page && @page['alt']
end

  def partial(name, locals = {})
    render_erb(File.join(SRC, 'partials', "#{name}.html.erb"), locals)
  end

  def render_erb(file, locals = {})
    tpl = ERB.new(File.read(file), trim_mode: '-')
    ctx = RenderContext.new(locals.merge(site: @site || {}, page: @page || {}))
    tpl.result(ctx.instance_eval { binding })
  end

  def json_ld(obj)
    %(<script type="application/ld+json">#{JSON.generate(obj).gsub('</', '<\/')}</script>)
  end

  # "İlgili yazılar" etc. Turkish-aware slug for heading ids.
  def slugify(text)
    map = { 'ç' => 'c', 'Ç' => 'c', 'ğ' => 'g', 'Ğ' => 'g', 'ı' => 'i', 'I' => 'i', 'İ' => 'i',
            'ö' => 'o', 'Ö' => 'o', 'ş' => 's', 'Ş' => 's', 'ü' => 'u', 'Ü' => 'u', 'â' => 'a', 'Â' => 'a' }
    text.to_s.gsub(/<[^>]+>/, '').chars.map { |c| map[c] || c }.join.downcase
        .gsub(/[^a-z0-9]+/, '-').gsub(/^-|-$/, '')
  end

# Shared form fields.
def f_name;  { name: 'name', label: t(:name), required: true, autocomplete: 'name', max: 100 }; end
def f_phone; { name: 'phone', label: t(:phone), type: 'tel', required: true, autocomplete: 'tel', inputmode: 'tel', placeholder: t(:phone_ph), max: 30 }; end
def f_org(label); { name: 'organization', label: label, required: true, autocomplete: 'organization' }; end
def f_city;  { name: 'city', label: t(:city), required: true, autocomplete: 'address-level2', max: 60 }; end
def f_message(label = t(:tell_us), placeholder = nil); { name: 'message', label: label, type: 'textarea', placeholder: placeholder }; end

  def faq_schema(pairs)
    {
      '@type' => 'FAQPage',
      'mainEntity' => pairs.map { |q, a| { '@type' => 'Question', 'name' => q, 'acceptedAnswer' => { '@type' => 'Answer', 'text' => a } } },
    }
  end

def fmt_date(date)
  "#{date.day} #{t(:months)[date.month - 1]} #{date.year}"
end
end

class RenderContext
  include Helpers
  def initialize(locals)
    locals.each do |k, v|
      instance_variable_set("@#{k}", v)
      define_singleton_method(k) { v }
    end
  end
end

include Helpers

# --------------------------------------------------------------- markdown ---
# Small Markdown subset used by the blog: ## headings, paragraphs, **bold**,
# *italic*, [links](url), "- " and "1. " lists, "> " quotes.

def md_inline(text)
  out = h(text)
  out = out.gsub(/\[([^\]]+)\]\(([^)\s]+)\)/) { %(<a href="#{$2}">#{$1}</a>) }
  out = out.gsub(/\*\*(.+?)\*\*/, '<strong>\1</strong>')
  out = out.gsub(/(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])/, '<em>\1</em>')
  out
end

def markdown(src)
  html = []
  toc = []
  blocks = src.strip.split(/\n{2,}/)
  blocks.each do |block|
    lines = block.split("\n")
    if block =~ /\A(#{'#'}{2,3}) (.+)\z/m
      level = $1.length
      text = $2.strip
      id = slugify(text)
      toc << { id: id, text: text } if level == 2
      html << %(<h#{level} id="#{id}">#{md_inline(text)}</h#{level}>)
    elsif lines.all? { |l| l =~ /\A- / }
      html << "<ul>\n" + lines.map { |l| "<li>#{md_inline(l.sub(/\A- /, ''))}</li>" }.join("\n") + "\n</ul>"
    elsif lines.all? { |l| l =~ /\A\d+\. / }
      html << "<ol>\n" + lines.map { |l| "<li>#{md_inline(l.sub(/\A\d+\. /, ''))}</li>" }.join("\n") + "\n</ol>"
    elsif lines.all? { |l| l.start_with?('>') }
      html << "<blockquote><p>#{md_inline(lines.map { |l| l.sub(/\A>\s?/, '') }.join(' '))}</p></blockquote>"
    else
      html << "<p>#{md_inline(lines.join(' '))}</p>"
    end
  end
  [html.join("\n"), toc]
end

def read_front_matter(file)
  raw = File.read(file)
  if raw =~ /\A---\n(.*?)\n---\n(.*)\z/m
    [YAML.safe_load($1, permitted_classes: [Date]), $2]
  else
    [{}, raw]
  end
end

# ------------------------------------------------------------------ build ---

def write(path, content)
  file = File.join(ROOT, path.end_with?('/') ? path + 'index.html' : path)
  FileUtils.mkdir_p(File.dirname(file))
  File.write(file, content)
  puts "  wrote #{file.sub(ROOT + '/', '')}"
end

def render_page(meta, body_html)
  @page = meta
  @site = { posts: POSTS[meta['lang'] || 'tr'] }
  render_erb(File.join(SRC, 'layout.html.erb'), body: body_html)
end

# Blog posts first: pages (blog list, AI page) link to them.
# Turkish posts: content/blog/*.md -> /blog/<slug>/
# English posts: content/blog/en/*.md -> /en/blog/<slug>/ (front matter
# `tr_slug` names the Turkish original, so the two link to each other).
def load_posts(dir, prefix, lang)
  Dir[File.join(dir, '*.md')].map do |file|
    meta, body = read_front_matter(file)
    html, toc = markdown(body)
    meta.merge('html' => html, 'toc' => toc, 'path' => "#{prefix}#{meta['slug']}/", 'lang' => lang)
  end.sort_by { |p| [p['order'] || 99, p['slug']] }
end

POSTS = {
  'tr' => load_posts(File.join(SRC, 'content', 'blog'), '/blog/', 'tr'),
  'en' => load_posts(File.join(SRC, 'content', 'blog', 'en'), '/en/blog/', 'en'),
}
POSTS['en'].each do |en|
  tr = POSTS['tr'].find { |p| p['slug'] == en['tr_slug'] } or raise "No Turkish post for #{en['slug']}"
  en['alt'] = tr['path']
  tr['alt'] = en['path']
end

SITEMAP = []

# path -> alternate-language path, for hreflang in the sitemap.
ALTERNATES = {}

puts 'Building pages'
page_files = Dir[File.join(SRC, 'pages', '*.html.erb')].sort.map { |f| [f, 'tr'] } +
             Dir[File.join(SRC, 'pages', 'en', '*.html.erb')].sort.map { |f| [f, 'en'] }
page_files.each do |file, page_lang|
  meta, body = read_front_matter(file)
  meta['lang'] = page_lang
  @page = meta
  @site = { posts: POSTS[page_lang] }
  body_html = ERB.new(body, trim_mode: '-').result(RenderContext.new(site: @site, page: meta).instance_eval { binding })
  write(meta['path'], render_page(meta, body_html))
  unless meta['noindex']
    SITEMAP << meta['path']
    ALTERNATES[meta['path']] = meta['alt'] if meta['alt']
  end
end

puts 'Building blog posts'
POSTS.each do |post_lang, posts|
  strings = STRINGS[post_lang]
  posts.each do |post|
    others = posts.reject { |p| p['slug'] == post['slug'] }.first(3)
    meta = {
      'title' => "#{post['title']} | #{strings[:blog_suffix]}",
      'description' => post['description'],
      'path' => post['path'],
      'alt' => post['alt'],
      'lang' => post_lang,
      'og_title' => post['title'],
      'post' => post,
      'related' => others,
      'nav' => 'ai',
      'schema' => [{
        '@type' => 'Article',
        'headline' => post['title'],
        'description' => post['description'],
        'datePublished' => post['date'].to_s,
        'dateModified' => (post['updated'] || post['date']).to_s,
        'inLanguage' => strings[:in_language],
        'mainEntityOfPage' => abs(post['path']),
        'image' => abs('/og.png'),
        'author' => { '@type' => 'Organization', 'name' => 'Assistune', 'url' => abs('/') },
        'publisher' => { '@id' => abs('/#organization') },
      }],
    }
    @page = meta
    @site = { posts: posts }
    write(post['path'], render_page(meta, partial('post', post: post, related: others)))
    SITEMAP << post['path']
    ALTERNATES[post['path']] = post['alt'] if post['alt']
  end
end

puts 'Building sitemap'
today = Date.today.iso8601
xml = +%(<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n)
SITEMAP.sort_by { |p| [p.start_with?('/en/') ? 1 : 0, %w[/ /en/].include?(p) ? 0 : 1, p] }.each do |p|
  xml << "  <url>\n    <loc>#{abs(p)}</loc>\n    <lastmod>#{today}</lastmod>\n"
  if (other = ALTERNATES[p])
    tr_path, en_path = p.start_with?('/en/') ? [other, p] : [p, other]
    xml << %(    <xhtml:link rel="alternate" hreflang="tr" href="#{abs(tr_path)}"/>\n)
    xml << %(    <xhtml:link rel="alternate" hreflang="en" href="#{abs(en_path)}"/>\n)
    xml << %(    <xhtml:link rel="alternate" hreflang="x-default" href="#{abs(tr_path)}"/>\n)
  end
  xml << "  </url>\n"
end
xml << "</urlset>\n"
write('sitemap.xml', xml)

puts 'Building llms.txt'
@page = {}
@site = { posts: POSTS['tr'], posts_en: POSTS['en'] }
write('llms.txt', render_erb(File.join(SRC, 'llms.txt.erb')))

puts 'Done.'
