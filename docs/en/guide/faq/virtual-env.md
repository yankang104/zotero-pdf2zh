# Virtual Environment

::: tip Coming Soon
English documentation is under construction. Please switch to Chinese for complete documentation: [虚拟环境问题](/zh/guide/faq/virtual-env).
:::

::: warning Windows Conda (v4.1.1)
Upgrade, then run `python update_packages.py --env-tool conda`. This release installs into the canonical Conda environment and uses `conda run` to locate Python. It no longer creates staging or backup environments.
:::

## Can I skip virtual environment management?

If you only use one engine (pdf2zh_next or pdf2zh) and have Python 3.12 globally, you can skip virtual environment management:

```shell
# Run in the extracted server folder, using the same Python environment as the Server.
# YK v4.2.4 bundles CPython 3.12 wheels for Windows x64. On other platforms, first
# build BabelDOC with Rust, Cargo and native build tools. Place matching YK wheels in server/wheels.
python -m pip install -r requirements.txt --find-links wheels pdf2zh_next==2.10.2+yk.4 BabelDOC==0.8.2+yk.2 PyMuPDF==1.28.2 "bitstring>=4.3.0,<5"
python server.py --enable_venv=False
```

The legacy pdf2zh engine needs a different PyMuPDF version. Use a separate [managed environment](../installation.md) for it.
