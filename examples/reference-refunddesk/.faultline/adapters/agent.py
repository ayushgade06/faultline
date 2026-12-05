# Faultline agent contract in 10 lines (Python). Run it with agent.command: "python agent.py".
import json, os, sys
import anthropic

task = json.loads(os.environ.get("FAULTLINE_TASK") or sys.stdin.read())          # {"id": ..., "prompt": ...}
client = anthropic.Anthropic(base_url=os.environ["ANTHROPIC_BASE_URL"], max_retries=0)  # Faultline's model proxy
mcp_url = os.environ["FAULTLINE_MCP_SHOP_URL"]                                    # Faultline's MCP proxy (Streamable HTTP)

def run_my_agent(prompt, client, mcp_url):                                        # <- your agent loop goes here
    return "TODO"

print(json.dumps({"final": run_my_agent(task["prompt"], client, mcp_url)}))       # last stdout line: the contract
