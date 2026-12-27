---
title: "MCP Sunucusu"
description: "Yapay zeka asistanlarının yerel veya uzak kod tabanlarını doğrudan paketlemesi, araması ve okuması için Repomix’i Model Context Protocol sunucusu olarak çalıştırın."
---

# MCP Sunucusu

Bu fork'ta, MCP aracı `select_task_context` yerel dosyaları bir görev için sıralar ve istenen token bütçesi dahilinde bir kod paketi döndürür. API anahtarı olmadan yerel olarak çalışır. Bir satıra öncelik vermek için göreve `path:line` ekleyin. İsteğe bağlı `related` alanı aynı dosyadan ikinci bir kod parçası içerir.

JavaScript ve TypeScript tanımlarına öncelik vermek ve kalan tokenları yeniden dağıtmak için `mode` değerini `structured` olarak ayarlayın. Varsayılan değer `linked` şeklindedir.

JavaScript ve TypeScript çağrılarını ve argüman olarak iletilen işlevleri iki düzeye kadar izlemek için `mode` değerini `trace` olarak ayarlayın. Aynı dosya içindeki ve göreli ES modülü içe aktarımlarındaki işlevler izlenir. Yalnızca taranan dosyalar kullanılır.

`mode=semantic` ayarında doğal dilde arama varsayılan olarak yerel model gerektirmez. Asistan özgün sorguyu `task` alanında tutup İngilizce çevirisini `translation` alanına ekleyebilir. İsteğe bağlı vektör modelini yalnızca `vectors=true` kullanacaksanız deponun kök dizininden kurun.

```sh
npm ci --prefix scripts/task-context/semantic --ignore-scripts
node scripts/task-context/semantic/setup.mjs
```

`semantic` modunda `symbols` en fazla 5 ASCII JS/TS tanımlayıcısı kabul eder. Her ad, başına isteğe bağlı olarak eklenebilen tek bir `#` dahil en fazla 80 karakter olabilir. `task` içinde tanınan yığın çerçeveleri ve açıkça belirtilen simgeler önerilerden önce gelir. Tek başına girilen sade bir ad da buna dahildir. Repomix önce tam eşleşmeleri sırayla dener. Açıkça belirtilen `#foo` yalnızca aynı adlı özel yöntemle eşleşir. Uygun bir tam eşleşme yoksa sade adları sırayla yeniden dener. Bu durumda `foo`, yalnızca `#foo` yöntemi tekse ve `foo` adlı normal bir bildirim yoksa bu yöntemle eşleşebilir.

Her adayın bildirimi ana kod parçasında eksiksiz yer almalıdır. Özel yöntemlerin benzersizliği de doğrulanmalıdır. `vectors=false` olduğunda Repomix, `task` ve `translation` alanlarını ayrı ayrı denetler. Önerisiz sonuçta özgün sorgunun en az iki farklı terimini içeren bir kod satırı varsa önerili sonuçta da bu koşulu karşılayan bir satır bulunmalıdır. Aynı kural sağlanan çeviriye bağımsız olarak uygulanır. Herhangi bir denetim başarısız olursa sıradaki öneri denenir. Hiçbiri kabul edilmezse özgün sorgu ve varsa çevirisi kullanılır.

Girdilerden biri iki terim kuralıyla korunuyorsa, kabul edilen tam bildirimlerden en az birinin adı, gövdesi, hemen önündeki görünür JSDoc veya çağrı zincirinden erişilen görünür bildirimi korunan girdiden bir terim içermelidir. İlgisiz parçalar ve tek başına çağrı konumları yeterli değildir; kısa sarmalayıcılar yardımcı işlevlerden destek alabilir. Korunan girdi yoksa zayıf eşleşmeler de mümkündür. Sınırlı ayrıştırma havuzunda her girdinin yerel eşleşmelerinin birleşimini ayrı ayrı kapsayan tek bir aynı adlı bildirim varsa tercih edilir. Eşitlik veya çelişki durumunda destekli bildirimler, tüm eşleşmeler boşsa zayıf adaylar da korunur. Bir dosyada eşitlik sürerse mevcut sırada yalnız bir ana bildirim seçilir. Bu, tüm depoda belirsizlik çözümü değildir; son kırpılmış paket yeniden denetlenir. Kabul edilen ad girdi adıdır, hedef bildirimin veya satırların bulunduğunun kanıtı değildir.

Repomix her kod paketinde açıkça belirtilen bir simge, yığın çerçevesi veya incelenen öneri için seçilen bir bildirimi tamamlamayı bir kez deneyebilir. Toplam bütçeyi aşmamak için diğer kod parçaları kısaltılabilir. İlk seçilen dosyalar, sıraları ve korunan satırlar değişmez. Bildirim eksik kalırsa öneri kabul edilmez. MCP yalnızca bütçeye sığan kod parçalarını döndürür. `symbol` gerçek adı gösterir. CLI özetinde kabul edilen öneri de `acceptedSymbol` alanında yer alır.

Repomix, [Model Context Protocol (MCP)](https://modelcontextprotocol.io)'yi destekler ve AI asistanlarının kod tabanınızla doğrudan etkileşime girmesini sağlar. MCP sunucusu olarak çalıştırıldığında Repomix, AI asistanlarının manuel dosya hazırlamaya gerek kalmadan yerel veya uzak depoları analiz için paketleyebileceği araçlar sunar.

> [!NOTE]
> Bu, kullanıcı geri bildirimlerine ve gerçek dünya kullanımına göre aktif olarak geliştireceğimiz deneysel bir özelliktir

## Repomix'i MCP Sunucusu Olarak Çalıştırma

Repomix'i MCP sunucusu olarak çalıştırmak için `--mcp` bayrağını kullanın:

```bash
repomix --mcp
```

Bu komut Repomix'i MCP sunucusu modunda başlatır ve Model Context Protocol'ü destekleyen AI asistanları tarafından kullanılabilir hale getirir.

## Sandbox Modu

Varsayılan olarak MCP sunucusu, kendisini çalıştıran kullanıcının erişebildiği her yolu okuyabilir. Bu, güvenilen yerel bir asistan için uygundur, ancak sunucu güvenilmeyen bir istemciye veya ajana açıldığında çok geniş kapsamlıdır. `--sandbox` bayrağı, sunucunun dosya araçlarını tek bir çalışma alanı dizinine sınırlar:

```bash
# Geçerli çalışma dizinine sınırla
repomix --mcp --sandbox

# Belirli bir dizine sınırla
repomix --mcp --sandbox path/to/project
```

Sandbox modu açıkken:

- **Her yol, çalışma alanı köküne görelidir.** Mutlak yollar, `~`, `..` ve Windows sürücü/UNC yolları reddedilir; kökün dışına çözümlenen yollar (sembolik bağlantılar üzerinden olanlar dahil) atlanır. Sonuçlar ve hata mesajları da göreli olduğundan ana makine yolları açığa çıkmaz. Bu durum, aşağıdaki araç referansındaki `directory` ve `path` argümanları için de geçerlidir: sandbox modunda bu değerleri, tabloların normalde tanımladığı mutlak yollar yerine çalışma alanı köküne göreli olarak verin.
- **Yalnızca salt okunur ve köke sınırlı araçlar kaydedilir:** `pack_codebase`, `read_repomix_output`, `grep_repomix_output`, `file_system_read_file` ve `file_system_read_directory`. Uzak paketleme, beceri oluşturma ve harici çıktıları ekleme devre dışı bırakılır; çünkü bunlar ağa erişir, dosya yazar veya keyfi yollara başvurur. İki `file_system_*` aracının kendisi de yalnızca sandbox modunda kullanılabilir; buna erişebilecekleri alanı çalışma alanı kökü sınırlar.
- **Yapılandırma dosyaları yüklenmez.** `pack_codebase`, paketlenen dizindeki `repomix.config.*` dosyasını ve genel yapılandırmanızı yok sayar.

`--sandbox` olmadan `pack_codebase`, paketlediği dizindeki `repomix.config.*` dosyasını yükler ve ona güvenir; bu, orada komut satırından `repomix` çalıştırmakla aynıdır. Yapılandırma dosyası koddur: yüklenirken çalışabilir ve depo dışındaki dosyaları okuyabilir ([Güvenlik](/tr/guide/security#bir-yapılandırma-dosyası-neden-koddur) bölümüne bakın). Asistanınız, klonlanmış üçüncü taraf depolar gibi güvenmediğiniz dizinleri paketleyebiliyorsa `--sandbox` kullanın.

Bu, işletim sistemi düzeyinde bir sandbox değil, araç yüzeyinin uygulama düzeyinde bir sınırlandırmasıdır (katmanlı savunma). Sunucuyu güvenilmeyen istemciler için barındırırken yine de platformunuzun olağan izolasyon yöntemlerini (konteynerler, ayrılmış kullanıcılar) kullanarak çalıştırın.

`--sandbox`, yalnızca MCP sunucusunu etkiler; `--mcp` olmadan hiçbir etkisi yoktur.

## MCP Sunucularını Yapılandırma

Repomix'i Claude gibi AI asistanlarıyla MCP sunucusu olarak kullanmak için MCP ayarlarını yapılandırmanız gerekir:

### VS Code için

VS Code'a Repomix MCP sunucusunu şu yöntemlerden biriyle kurabilirsiniz:

1. **Kurulum Rozetini Kullanarak:**

  [![VS Code'a Kur](https://img.shields.io/badge/VS_Code-VS_Code?style=flat-square&label=Install%20Server&color=0098FF)](vscode:mcp/install?%7B%22name%22%3A%22repomix%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22repomix%22%2C%22--mcp%22%5D%7D)<br>
  [![VS Code Insiders'a Kur](https://img.shields.io/badge/VS_Code_Insiders-VS_Code_Insiders?style=flat-square&label=Install%20Server&color=24bfa5)](vscode-insiders:mcp/install?%7B%22name%22%3A%22repomix%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22repomix%22%2C%22--mcp%22%5D%7D)

2. **Komut Satırını Kullanarak:**

  ```bash
  code --add-mcp '{"name":"repomix","command":"npx","args":["-y","repomix","--mcp"]}'
  ```

  VS Code Insiders için:
  ```bash
  code-insiders --add-mcp '{"name":"repomix","command":"npx","args":["-y","repomix","--mcp"]}'
  ```

### Cline (VS Code eklentisi) için

`cline_mcp_settings.json` dosyasını düzenleyin:

```json
{
  "mcpServers": {
    "repomix": {
      "command": "npx",
      "args": [
        "-y",
        "repomix",
        "--mcp"
      ]
    }
  }
}
```

### Cursor için

Cursor'da `Cursor Settings` > `MCP` > `+ Add new global MCP server` yolunu izleyerek Cline ile benzer bir yapılandırmayla yeni bir MCP sunucusu ekleyin.

### Claude Desktop için

`claude_desktop_config.json` dosyasını Cline yapılandırmasına benzer şekilde düzenleyin.

### Claude Code için

[Claude Code](https://docs.anthropic.com/en/docs/claude-code/overview)'da Repomix'i MCP sunucusu olarak yapılandırmak için şu komutu kullanın:

```bash
claude mcp add repomix -- npx -y repomix --mcp
```

Alternatif olarak, daha kolay bir deneyim için **resmi Repomix eklentilerini** kullanabilirsiniz. Eklentiler doğal dil komutları ve daha basit kurulum sunar. Ayrıntılar için [Claude Code Eklentileri](/tr/guide/claude-code-plugins) belgelerine bakın.

### npx yerine Docker Kullanımı

npx yerine Docker kullanarak da Repomix'i MCP sunucusu olarak çalıştırabilirsiniz:

```json
{
  "mcpServers": {
    "repomix-docker": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "ghcr.io/yamadashy/repomix",
        "--mcp"
      ]
    }
  }
}
```

## Kullanılabilir MCP Araçları

MCP sunucusu olarak çalışırken Repomix şu araçları sunar:

### pack_codebase

Bu araç, yerel bir kod dizinini AI analizine uygun birleşik bir XML dosyasına paketler. Kod tabanı yapısını analiz eder, ilgili kod içeriğini çıkarır ve metrikler, dosya ağacı ile biçimlendirilmiş kod içeriği dahil kapsamlı bir rapor oluşturur.

**Parametreler:**

| Parametre | Zorunlu | Varsayılan | Açıklama |
|-----------|---------|------------|----------|
| `directory` | Evet | — | Paketlenecek dizinin mutlak yolu |
| `compress` | Hayır | `false` | Uygulama ayrıntılarını kaldırırken temel kod imzalarını ve yapısını çıkarmak için Tree-sitter sıkıştırmasını etkinleştirin. Token kullanımını yaklaşık %70 azaltırken anlam bütünlüğünü korur. `grep_repomix_output` artımlı içerik getirmeye izin verdiğinden genellikle gerekli değildir. |
| `includePatterns` | Hayır | — | fast-glob desenleri kullanarak eklenecek dosyalar. Virgülle ayrılmış (örn. `"**/*.{js,ts}"`, `"src/**,docs/**"`) |
| `ignorePatterns` | Hayır | — | fast-glob desenleri kullanarak hariç tutulacak ek dosyalar. Virgülle ayrılmış (örn. `"test/**,*.spec.js"`). `.gitignore` ve yerleşik dışlamaları tamamlar. |
| `outputPatterns` | Hayır | — | Yapılandırma dosyasındaki [`output.patterns`](./configuration.md) seçeneğini yansıtan, dosya başına dahil etme düzeyleri. `{ "pattern": string, "compress"?: boolean, "directoryStructureOnly"?: boolean }` girdilerinden oluşan bir dizi. Eşleşen ilk desen kazanır; `directoryStructureOnly`, `compress`'e göre önceliklidir ve her iki bayrağın da bulunmadığı bir eşleşme tam içeriği zorunlu kılar (dosyaları genel bir `compress`'ten muaf tutmak için kullanışlıdır). Hedef deponun `repomix.config.json` dosyasındaki tüm `output.patterns` ayarlarının yerine geçer. |
| `topFilesLength` | Hayır | `10` | Metrik özetinde gösterilecek boyuta göre en büyük dosya sayısı |
| `style` | Hayır | `xml` | Çıktı format stili: `xml`, `markdown`, `json` veya `plain` |

**Örnek:**
```json
{
  "directory": "/path/to/your/project",
  "compress": true,
  "includePatterns": "src/**/*.ts,**/*.md",
  "ignorePatterns": "**/*.log,tmp/",
  "outputPatterns": [
    { "pattern": "src/core/**" },
    { "pattern": "docs/**/*", "directoryStructureOnly": true }
  ],
  "topFilesLength": 10
}
```

Yukarıdaki örnekte (`compress: true`, eşleşmeyen dosyalar için genel kural görevi görür), `src/core/` altındaki dosyalar tam içerikli tutulur, `docs/` altındaki dosyalar yalnızca dizin yapısında listelenir ve geri kalan her şey sıkıştırılır.

### pack_remote_repository

Bu araç, bir GitHub deposunu getirir, klonlar ve AI analizine uygun birleşik bir XML dosyasına paketler. Uzak depoyu otomatik olarak klonlar, yapısını analiz eder ve kapsamlı bir rapor oluşturur.

**Parametreler:**

| Parametre | Zorunlu | Varsayılan | Açıklama |
|-----------|---------|------------|----------|
| `remote` | Evet | — | GitHub deposu URL'si veya `kullanıcı/depo` biçimi (örn. `"yamadashy/repomix"`, `"https://github.com/user/repo"` veya `"https://github.com/user/repo/tree/branch"`) |
| `compress` | Hayır | `false` | Uygulama ayrıntılarını kaldırırken temel kod imzalarını ve yapısını çıkarmak için Tree-sitter sıkıştırmasını etkinleştirin. Token kullanımını yaklaşık %70 azaltırken anlam bütünlüğünü korur. `grep_repomix_output` artımlı içerik getirmeye izin verdiğinden genellikle gerekli değildir. |
| `includePatterns` | Hayır | — | fast-glob desenleri kullanarak eklenecek dosyalar. Virgülle ayrılmış (örn. `"**/*.{js,ts}"`, `"src/**,docs/**"`) |
| `ignorePatterns` | Hayır | — | fast-glob desenleri kullanarak hariç tutulacak ek dosyalar. Virgülle ayrılmış (örn. `"test/**,*.spec.js"`). `.gitignore` ve yerleşik dışlamaları tamamlar. |
| `outputPatterns` | Hayır | — | Yapılandırma dosyasındaki [`output.patterns`](./configuration.md) seçeneğini yansıtan, dosya başına dahil etme düzeyleri. `{ "pattern": string, "compress"?: boolean, "directoryStructureOnly"?: boolean }` girdilerinden oluşan bir dizi. Eşleşen ilk desen kazanır; `directoryStructureOnly`, `compress`'e göre önceliklidir ve her iki bayrağın da bulunmadığı bir eşleşme tam içeriği zorunlu kılar (dosyaları genel bir `compress`'ten muaf tutmak için kullanışlıdır). |
| `topFilesLength` | Hayır | `10` | Metrik özetinde gösterilecek boyuta göre en büyük dosya sayısı |
| `style` | Hayır | `xml` | Çıktı format stili: `xml`, `markdown`, `json` veya `plain` |

**Örnek:**
```json
{
  "remote": "yamadashy/repomix",
  "compress": true,
  "includePatterns": "src/**/*.ts,**/*.md",
  "ignorePatterns": "**/*.log,tmp/",
  "outputPatterns": [
    { "pattern": "src/core/**" },
    { "pattern": "docs/**/*", "directoryStructureOnly": true }
  ],
  "topFilesLength": 10
}
```

### read_repomix_output

Bu araç, Repomix tarafından oluşturulan çıktı dosyasının içeriğini okur. Büyük dosyalar için satır aralığı belirterek kısmi okumayı destekler. Bu araç, doğrudan dosya sistemi erişiminin sınırlı olduğu ortamlar için tasarlanmıştır.

**Parametreler:**

| Parametre | Zorunlu | Varsayılan | Açıklama |
|-----------|---------|------------|----------|
| `outputId` | Evet | — | Okunacak Repomix çıktı dosyasının kimliği |
| `startLine` | Hayır | Dosya başı | Başlangıç satır numarası (1 tabanlı, dahil) |
| `endLine` | Hayır | Dosya sonu | Bitiş satır numarası (1 tabanlı, dahil) |

**Özellikler:**
- Web tabanlı ortamlar veya korumalı uygulamalar için özel olarak tasarlanmıştır
- Daha önce oluşturulan çıktıların içeriğini kimliklerini kullanarak getirir
- Dosya sistemi erişimi gerektirmeden paketlenmiş kod tabanına erişim sağlar
- Büyük dosyalar için kısmi okumayı destekler

**Örnek:**
```json
{
  "outputId": "8f7d3b1e2a9c6054",
  "startLine": 100,
  "endLine": 200
}
```

### grep_repomix_output

Bu araç, JavaScript RegExp sözdizimini kullanan grep benzeri işlevsellikle bir Repomix çıktı dosyasında desen arar. Eşleşmelerin çevresinde isteğe bağlı bağlam satırlarıyla birlikte eşleşen satırları döndürür.

**Parametreler:**

| Parametre | Zorunlu | Varsayılan | Açıklama |
|-----------|---------|------------|----------|
| `outputId` | Evet | — | Aranacak Repomix çıktı dosyasının kimliği |
| `pattern` | Evet | — | Arama deseni (JavaScript RegExp sözdizimi) |
| `contextLines` | Hayır | `0` | Her eşleşmeden önce ve sonra gösterilecek bağlam satırı sayısı. `beforeLines`/`afterLines` belirtilmişse geçersiz kılınır. |
| `beforeLines` | Hayır | — | Her eşleşmeden önce gösterilecek satırlar (`grep -B` gibi). `contextLines`'dan önceliklidir. |
| `afterLines` | Hayır | — | Her eşleşmeden sonra gösterilecek satırlar (`grep -A` gibi). `contextLines`'dan önceliklidir. |
| `ignoreCase` | Hayır | `false` | Büyük/küçük harfe duyarsız eşleşme gerçekleştirin |

**Özellikler:**
- Güçlü desen eşleştirme için JavaScript RegExp sözdizimini kullanır
- Eşleşmeleri daha iyi anlamak için bağlam satırlarını destekler
- Önceki/sonraki bağlam satırlarının ayrı kontrolüne olanak tanır
- Büyük/küçük harfe duyarlı ve duyarsız arama seçenekleri

**Örnek:**
```json
{
  "outputId": "8f7d3b1e2a9c6054",
  "pattern": "function\\s+\\w+\\(",
  "contextLines": 3,
  "ignoreCase": false
}
```

### file_system_read_file ve file_system_read_directory

Bu iki dosya sistemi aracı yalnızca [sandbox modunda](#sandbox-modu) (`--sandbox`) kullanılabilir; buna erişebilecekleri alanı çalışma alanı kökü sınırlar. `--sandbox` olmadan kaydedilmezler.

1. `file_system_read_file`
  - Çalışma alanı köküne göreli bir yoldaki dosya içeriğini okur (örn. `src/index.ts`)
  - Ek bir sezgisel önlem olarak bilinen gizli bilgi biçimleriyle ([Secretlint](https://github.com/secretlint/secretlint)) eşleşen içeriği reddeder; erişim sınırı tarama değil, çalışma alanı köküdür
  - Geçersiz yollar için ana makine yollarını açığa çıkarmadan açık hata mesajları döndürür

2. `file_system_read_directory`
  - Çalışma alanı köküne göreli bir yoldaki dizinin içeriğini listeler (örn. `.` veya `src`)
  - Hem dosyaları hem dizinleri açık göstergelerle (`[FILE]` veya `[DIR]`) gösterir
  - Proje yapısını keşfetmek ve kod tabanı organizasyonunu anlamak için kullanışlıdır

**Örnek:**
```typescript
// Dosya okuma
const fileContent = await tools.file_system_read_file({
  path: 'src/index.ts'
});

// Dizin içeriğini listeleme
const dirContent = await tools.file_system_read_directory({
  path: 'src'
});
```

Bu araçlar, AI asistanlarının şunları yapması gerektiğinde özellikle kullanışlıdır:
- Çalışma alanındaki belirli dosyaları analiz etmek
- Dizin yapılarında gezinmek
- Dosya varlığını ve erişilebilirliğini doğrulamak

## Repomix'i MCP Sunucusu Olarak Kullanmanın Avantajları

Repomix'i MCP sunucusu olarak kullanmak birçok avantaj sunar:

1. **Doğrudan Entegrasyon**: AI asistanları, manuel dosya hazırlamaya gerek kalmadan kod tabanınızı doğrudan analiz edebilir.
2. **Verimli İş Akışı**: Dosyaları manuel olarak oluşturma ve yükleme ihtiyacını ortadan kaldırarak kod analizi sürecini kolaylaştırır.
3. **Tutarlı Çıktı**: AI asistanının kod tabanını tutarlı ve optimize edilmiş bir biçimde almasını sağlar.
4. **Gelişmiş Özellikler**: Kod sıkıştırma, token sayımı ve güvenlik kontrolleri gibi Repomix'in tüm özelliklerinden yararlanır.

Yapılandırıldıktan sonra AI asistanınız, kod tabanlarını analiz etmek için Repomix'in yeteneklerini doğrudan kullanabilir ve kod analizi iş akışlarını daha verimli hale getirir.

## İlgili Kaynaklar

- [Claude Code Eklentileri](/tr/guide/claude-code-plugins) - Claude Code için pratik eklenti entegrasyonu
- [Yapılandırma](/tr/guide/configuration) - Repomix davranışını özelleştirin
- [Komut Satırı Seçenekleri](/tr/guide/command-line-options) - Tam CLI referansı
- [Çıktı Formatları](/tr/guide/output) - Mevcut çıktı formatları hakkında bilgi edinin
