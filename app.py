
from fastapi import FastAPI, Request
from pydantic import BaseModel
from transformers import T5ForConditionalGeneration, T5Tokenizer
import torch
import re
from fastapi.templating import Jinja2Templates
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

# FastAPI application
app = FastAPI(
    title="Text Summarizer",
    description="Text summarization using T5 Transformer",
    version="1.0"
)

# Load trained model and tokenizer
model = T5ForConditionalGeneration.from_pretrained("./saved_summary_model")
tokenizer = T5Tokenizer.from_pretrained("./saved_summary_model")

# Device selection
if torch.backends.mps.is_available():
    device = torch.device("mps")
elif torch.cuda.is_available():
    device = torch.device("cuda")
else:
    device = torch.device("cpu")

print(device)
model.to(device)

# Templates directory
templates = Jinja2Templates(directory=".")

# Static assets (CSS, JS, images)
app.mount("/static", StaticFiles(directory="static"), name="static")

# Input data model
class DialogueInput(BaseModel):
    dialogue: str


# Preprocessing
def clean_data(text):
    text = re.sub(r"\r\n", " ", text)  # Remove line breaks
    text = re.sub(r"\s+", " ", text)   # Remove extra spaces
    text = re.sub(r"<.*?>", " ", text) # Remove HTML tags
    text = text.strip().lower()

    return text


# Generate summary
def summarize_dialogue(dialogue: str) -> str:

    dialogue = clean_data(dialogue)

    # Tokenization
    inputs = tokenizer(
        dialogue,
        padding="max_length",
        max_length=512,
        truncation=True,
        return_tensors="pt"
    ).to(device)

    # Generate the summary (token IDs)
    model.to(device)

    targets = model.generate(
        input_ids=inputs["input_ids"],
        attention_mask=inputs["attention_mask"],
        max_length=150,
        num_beams=4,
        early_stopping=True
    )

    # Decode the output
    summary = tokenizer.decode(
        targets[0],
        skip_special_tokens=True
    )  # Remove EOS, SEP and other special tokens

    return summary


# API endpoints

# POST endpoint for summarization
@app.post("/summarize/")
async def summarize(dialogue_input: DialogueInput):

    summary = summarize_dialogue(dialogue_input.dialogue)

    return {"summary": summary}


# GET endpoint for Home page
# @app.get("/", response_class=HTMLResponse)
# async def Home(request: Request):

#     return templates.TemplateResponse(
#         "index.html",
#         {"request": request}
#     )

@app.get("/", response_class=HTMLResponse)
async def Home(request: Request):

    return templates.TemplateResponse(
        request=request,
        name="index.html",
        context={}
    )
