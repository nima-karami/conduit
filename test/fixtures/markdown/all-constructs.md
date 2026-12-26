---
title: All constructs
tags: [fixture, markdown]
---

# Heading one

Setext heading
--------------

### Heading three

#### Heading four

##### Heading five

###### Heading six

A paragraph with *emphasis*, _underscored emphasis_, __strong__, **strong**, `code`,
~~strike~~, a [relative link](other.md), a [reference link][ref], an autolink
<https://example.com>, an entity &copy;, inline <kbd>Ctrl</kbd> HTML and a hard break  
on the next line.

* star bullet
* second star
  + nested plus
  + nested plus two

5. five
6. six
7. seven

- [ ] task open
- [x] task done

> A plain quote
> over two lines.

> [!NOTE]
> An alert note.

> [!WARNING]
> An alert warning.

| left | center | right |
|:-----|:------:|------:|
| a    | b      | c     |
| 1    | 2      | 3     |

```ts
const x: number = 1;
```

~~~python
print("tilde fence")
~~~

    indented code line one
    indented code line two

```mermaid
graph TD; A-->B
```

$$
E = mc^2
$$

<details><summary>Raw HTML</summary>hidden body</details>

<!-- an html comment that must survive -->

![an image](pic.png)

***

Footnote reference[^note].

[^note]: The footnote text.

[ref]: https://example.com/ref "Reference title"
