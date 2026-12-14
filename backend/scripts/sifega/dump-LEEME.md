# Alimentos registrados en Argentina — dump de mati.lol ({{FECHA}})

Datos públicos de los registros oficiales de alimentos (RNPA), bajados de los portales
de SENASA/INAL y de las provincias que publican fichas, más el catálogo de códigos de
barras de Precios Claros (SEPA).

## Qué hay

| Archivo | Filas | Contenido |
|---|---|---|
| `buscador.html` | — | Buscador offline: abrilo en el navegador |
| `tablas_nutricionales.csv` | {{tablas_nutricionales}} | Productos con tabla nutricional oficial (por porción) |
| `fichas.csv` | {{fichas}} | Fichas de producto de cada portal (titular, categoría, ingredientes, RNE) |
| `registro_senasa.csv` | {{registro_senasa}} | Listado de RNPA del buscador nacional de SENASA |
| `chubut_productos.csv` | {{chubut_productos}} | Registros del portal de Bromatología de Chubut (RNPA + provinciales) |
| `sepa_ean.csv` | {{sepa_ean}} | Códigos de barras vistos en Precios Claros, con descripción y marca |
| `ean_a_registro.csv` | {{ean_a_registro}} | Cruce EAN → producto registrado (por texto, ver confianza) |
| `alimentos.sqlite` | — | Todas las tablas anteriores en una base SQLite |

## Fuentes

- **INAL nacional**: `sifega.senasa.gob.ar` (buscador de RNPA, modo información nutricional, fichas).
- **Santa Fe**: ASSAL, `www.assal.gov.ar/assa/consultaProducto`.
- **Buenos Aires, Tucumán, Río Negro**: `<provincia>-sifega.senasa.gob.ar/consultaProducto`.
- **Chubut**: `dsachubut.sytes.net/consulta-publica`.
- **SEPA / Precios Claros**: datos.produccion.gob.ar (dataset `sepa-precios`).

## Ojo con

- Las fichas oficiales **no traen código de barras**. Los EAN de `ean_a_registro.csv` salen
  de cruzar marca + descripción contra SEPA: usá `confianza = alta`; `media` y `ambigua`
  tienen errores.
- Buenos Aires no publica tabla nutricional; Córdoba, Mendoza, Entre Ríos y el resto no
  publican fichas de producto. Por eso faltan muchas marcas de supermercado.
- Los valores nutricionales son los declarados en el registro, por la porción indicada.
- Los rótulos/PDF adjuntos requieren login y no están incluidos.
