from core.prompts import generate_shared_prompt, get_prompt_faithfulness, get_prompt_expressiveness
from rich.console import Console
from rich.table import Table
from rich import box
from core.utils import *
console = Console()


def valid_translate_result(result: dict, required_keys: list, required_sub_keys: list):
    if not isinstance(result, dict):
        return {"status": "error", "message": "Translation result must be an object"}
    # Check for the required key
    if not all(key in result for key in required_keys):
        return {"status": "error", "message": f"Missing required key(s): {', '.join(set(required_keys) - set(result.keys()))}"}

    # Check for required sub-keys in all required items; extra keys added by the model are ignored
    for key in required_keys:
        if not isinstance(result[key], dict) or not all(isinstance(result[key].get(sub_key), str) for sub_key in required_sub_keys):
            return {"status": "error", "message": f"Missing or non-text fields in translation item {key}: {', '.join(required_sub_keys)}"}
        if any(field in required_sub_keys and not result[key][field].strip() for field in ('direct', 'free')):
            return {"status": "error", "message": f"Empty translation in item {key}"}

    return {"status": "success", "message": "Translation completed"}


def translate_lines(lines, previous_content_prompt, after_cotent_prompt, things_to_note_prompt, summary_prompt, index=0):
    check_cancel()
    shared_prompt = generate_shared_prompt(previous_content_prompt, after_cotent_prompt, summary_prompt, things_to_note_prompt)

    source = lines.split('\n')
    keys = [str(i) for i in range(1, len(source) + 1)]

    def valid_faith(data):
        check = valid_translate_result(data, keys, ['origin', 'direct'])
        if check['status'] == 'success' and any(data[key]['origin'] != line for key, line in zip(keys, source)):
            return {"status": "error", "message": "Translation changed the original source lines"}
        return check

    def translate(prompt, step, validate):
        result = ask_gpt(
            prompt, resp_type='json', valid_def=validate,
            log_title=f'translate_{step}', request_context={'chunkIndex': index},
        )
        return {key: result[key] for key in keys}

    faithful = translate(get_prompt_faithfulness(lines, shared_prompt), 'faithfulness', valid_faith)
    for item in faithful.values():
        item['direct'] = item['direct'].replace('\n', ' ').strip()

    polished = None
    if load_key('reflect_translate'):
        check_cancel()
        prompt = get_prompt_expressiveness(faithful, lines, shared_prompt)
        try:
            polished = translate(
                prompt, 'expressiveness', lambda data: valid_translate_result(data, keys, ['free']),
            )
        except ValueError as error:
            console.print(f'Block {index} kept its direct translation because the revision was invalid ({error}).', markup=False)

    table = Table(title="Translation Results", show_header=False, box=box.ROUNDED)
    table.add_column("Translations", style="bold")
    translated = []
    for key in keys:
        direct = faithful[key]['direct']
        table.add_row(f"[cyan]Origin:  {faithful[key]['origin']}[/cyan]")
        table.add_row(f"[magenta]Direct:  {direct}[/magenta]")
        if polished is not None:
            revised = polished[key]['free'].replace('\n', ' ').strip()
            table.add_row(f"[green]Free:    {revised}[/green]")
            translated.append(revised)
        else:
            translated.append(direct)
    console.print(table)
    return '\n'.join(translated), lines


if __name__ == '__main__':
    lines = '''All of you know Andrew Ng as a famous computer science professor at Stanford.
He was really early on in the development of neural networks with GPUs.
Of course, a creator of Coursera and popular courses like deeplearning.ai.
Also the founder and creator and early lead of Google Brain.'''
    translate_lines(lines, None, None, None, None)
